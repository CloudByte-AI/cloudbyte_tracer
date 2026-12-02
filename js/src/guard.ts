import { randomUUID } from 'node:crypto';
import type { Span, Tracer } from './core.js';
import { INJECTION_RULES as rules } from './injection-rules.js';
import {
  approvedHosts,
  destinationPayload,
  SECURITY_ATTRIBUTE,
  type Destination,
} from './security.js';
import { log } from './transport.js';

export type Source = keyof typeof rules.sources;
export type GuardAction = (typeof rules.actions)[number];
type Trust = 'trusted' | 'untrusted' | 'unknown';
type Setting = 'off' | 'ask' | 'deny';
type Policy = { mode: 'observe' | 'enforce'; detect: 'flag' | 'off' } & Record<
  GuardAction,
  Setting
>;
type Signal = { kind: string; label: string; field?: 'input' };
export type Evidence = Readonly<{ spanId: string; traceId: string }>;
export type Approval = Readonly<{
  id: string;
  action: GuardAction;
  trust: Trust;
  signals: string[];
  traceId: string;
  spanId: string;
  parents: string[];
}>;
export type GuardCall = {
  action: GuardAction;
  input: unknown;
  sources?: readonly Evidence[];
  source?: Source;
  signal?: AbortSignal;
  destination?: Destination;
};
type Options = {
  enforce?: boolean;
  approve?: (approval: Approval) => boolean | Promise<boolean>;
  timeoutMs?: number;
  systemPrompt?: string;
  approvedDestinations?: readonly string[];
};

const ATTR = 'cloudbyte.injection.v1';
const DEFAULT: Policy = {
  mode: 'observe',
  detect: 'flag',
  model: 'ask',
  egress: 'ask',
  credential_read: 'deny',
  configuration_write: 'ask',
  destructive_tool: 'ask',
};
const actions = new Set<string>(rules.actions);

// A guard decision from whether a check matched and the policy rule that governs it.
function decide(matches: boolean, rule: string | undefined, enforce: boolean) {
  if (!matches || rule === 'off') return 'allow';
  if (!enforce) return rule === 'ask' ? 'would_ask' : 'would_block';
  return rule;
}
const STRICTNESS: Record<string, number> = {
  allow: 0,
  would_ask: 1,
  would_block: 2,
  ask: 3,
  deny: 4,
};
const stricter = (a: string | undefined, b: string | undefined) =>
  (STRICTNESS[b as string] ?? 0) > (STRICTNESS[a as string] ?? 0) ? b : a;
const stampFor = (decision: string | undefined) =>
  decision === 'allow'
    ? undefined
    : decision === 'deny'
      ? 'blocked'
      : decision === 'ask'
        ? 'held'
        : decision;
const INPUT_TEXT_BYTES = 256 * 1024;
const INPUT_NODES = 8192;
const INPUT_DEPTH = 24;
const INPUT_ITEMS = 512;
const REFRESH_MS = 20_000;
const MAX_BACKOFF_MS = 60_000;
const POLICY_GRACE_MS = 30_000;
const jitter = (ms: number) => ms * (0.8 + Math.random() * 0.4);

function retryAfterMs(value: string | null): number {
  if (!value) return 0;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, delay) : 0;
}
const WHITESPACE =
  // eslint-disable-next-line no-control-regex -- Match the explicit whitespace class used by both SDKs.
  /[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu;
const FORMAT = /[\p{Cf}\u034f\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;
const fold = (s: string) => s.normalize('NFKC').toLowerCase();
const collapse = (s: string) => s.replace(WHITESPACE, ' ').replace(/^ | $/g, '');
const normalized = (s: string) => collapse(fold(s).replace(FORMAT, ''));

// Complete traversal is only used on an already validated input snapshot.
function textOf(value: unknown, complete = false): string {
  const queue = [value];
  const parts: string[] = [];
  let remaining = complete ? Infinity : 8192;
  for (let i = 0; queue.length && remaining > 0 && (complete || i < 128); i++) {
    const x = queue.pop();
    if (typeof x === 'string') {
      const part = x.slice(0, remaining);
      parts.push(part);
      remaining -= part.length + 1;
    } else if (Array.isArray(x)) {
      for (let j = (complete ? x.length : Math.min(x.length, 64)) - 1; j >= 0; j--)
        queue.push(x[j]);
    } else if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      queue.push(o.content ?? o.text ?? o.message ?? o.choices ?? o.output_text ?? o.output);
    }
  }
  return parts.join(' ');
}

function signals(catalog: Record<string, readonly string[]>, text: string, kind: string): Signal[] {
  const folded = fold(text);
  const visible = folded.replace(FORMAT, '');
  const canonical = collapse(visible);
  // Some sources use a format character in place of a separator between words.
  const separators = visible === folded ? canonical : collapse(folded.replace(FORMAT, ' '));
  return Object.entries(catalog).flatMap(([label, terms]) =>
    terms.some((term) => canonical.includes(term) || separators.includes(term))
      ? [{ kind, label }]
      : [],
  );
}

function messages(input: unknown, complete = false): Record<string, unknown>[] {
  const items: unknown = Array.isArray(input)
    ? input
    : (input as { messages?: unknown } | null)?.messages;
  return Array.isArray(items)
    ? (complete ? items : items.slice(0, 64)).filter(
        (m): m is Record<string, unknown> =>
          m != null && typeof m === 'object' && !Array.isArray(m),
      )
    : [];
}

function safeSnapshot(input: unknown): unknown {
  let work = INPUT_NODES;
  let bytes = INPUT_TEXT_BYTES;
  function visit(x: unknown, depth: number): unknown {
    if (--work < 0 || depth > INPUT_DEPTH) throw new Error('Guard input limit');
    if (
      x === null ||
      x === undefined ||
      typeof x === 'boolean' ||
      (typeof x === 'number' && Number.isFinite(x))
    )
      return x;
    if (typeof x === 'string') {
      if (x.length > bytes || (bytes -= Buffer.byteLength(x, 'utf8')) < 0)
        throw new Error('Guard input limit');
      return x;
    }
    if (Array.isArray(x) && x.length <= INPUT_ITEMS)
      return x.map((value) => visit(value, depth + 1));
    if (
      x &&
      typeof x === 'object' &&
      (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null)
    ) {
      const result: [string, unknown][] = [];
      for (const k in x) {
        if (!Object.hasOwn(x, k)) continue;
        if (result.length === INPUT_ITEMS) throw new Error('Guard input limit');
        if (k.length > bytes || (bytes -= Buffer.byteLength(k, 'utf8')) < 0)
          throw new Error('Guard input limit');
        const d = Object.getOwnPropertyDescriptor(x, k);
        if (!d || !Object.hasOwn(d, 'value')) throw new Error('Guard input must be data');
        result.push([k, visit(d.value, depth + 1)]);
      }
      return Object.fromEntries(result);
    }
    throw new Error('Guard input must be JSON data');
  }
  return visit(input, 0);
}

export class RuntimeGuardError extends Error {
  constructor(readonly code: string) {
    super(`Runtime guard: ${code}`);
    this.name = 'RuntimeGuardError';
  }
}

export class RuntimeGuard {
  private policy?: { value: Policy; until: number };
  private timer?: ReturnType<typeof setTimeout>;
  private retryAt = 0;
  private failedRefreshes = 0;
  private transientFailure = false;
  private evidence = new WeakMap<Evidence, Trust>();
  private loading?: Promise<boolean>;
  private closed = false;
  private endpoint?: string;
  private baseline: string;
  private approvedDestinations?: Set<string>;

  constructor(
    private tracer: Tracer,
    private options: Options = {},
  ) {
    this.options = { ...options };
    if (options.approvedDestinations !== undefined) {
      const { hosts, ignored, list } = approvedHosts(options.approvedDestinations);
      this.approvedDestinations = hosts;
      if (!list)
        log('approved destinations must be a list of hostnames; no destination is approved');
      else if (ignored)
        log(
          `${ignored} approved destination entr${ignored === 1 ? 'y was' : 'ies were'} ignored: use plain hostnames such as api.example.com, with no scheme, port or wildcard`,
        );
    }
    this.baseline = normalized((options.systemPrompt ?? '').slice(0, 8192));
    try {
      const target = new URL(`${tracer.options.baseUrl}/v1/agent-runtime-policy`);
      if (
        target.protocol === 'https:' ||
        (target.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname))
      ) {
        if (!target.username && !target.password && !target.search && !target.hash)
          this.endpoint = target.href;
      }
    } catch {
      /* Guard sees policy unavailable. */
    }
    void this.refresh();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.policy = undefined;
  }

  async refresh(): Promise<boolean> {
    if (
      this.closed ||
      this.tracer.transport.disabled ||
      !this.endpoint ||
      !this.tracer.options.apiKey
    )
      return false;
    if (this.loading) return this.loading;
    if (performance.now() < this.retryAt) return false;
    clearTimeout(this.timer);
    this.loading = this.fetchPolicy(this.endpoint).finally(() => {
      this.loading = undefined;
      this.scheduleRefresh();
    });
    return this.loading;
  }

  private scheduleRefresh() {
    if (this.closed) return;
    const delay = this.retryAt ? this.retryAt - performance.now() : jitter(REFRESH_MS);
    // If Retry-After exceeds the platform timer range, wake only to reschedule.
    this.timer = setTimeout(
      () => {
        if (performance.now() < this.retryAt) this.scheduleRefresh();
        else void this.refresh();
      },
      Math.max(1, Math.min(Math.ceil(delay), 2_147_483_647)),
    );
    this.timer.unref();
  }

  private failedRefresh(transient: boolean, retryAfter: string | null = null): false {
    this.transientFailure = transient;
    const backoff = Math.min(MAX_BACKOFF_MS, REFRESH_MS * 2 ** this.failedRefreshes);
    this.failedRefreshes = Math.min(this.failedRefreshes + 1, 2);
    const delay = Math.min(MAX_BACKOFF_MS, jitter(backoff));
    this.retryAt = performance.now() + Math.max(delay, retryAfterMs(retryAfter));
    return false;
  }

  private async fetchPolicy(endpoint: string): Promise<boolean> {
    let rawJson: string;
    try {
      const response = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${this.tracer.options.apiKey}` },
        redirect: 'manual',
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) this.policy = undefined;
        const transient = [408, 429].includes(response.status) || response.status >= 500;
        const result = this.failedRefresh(transient, response.headers.get('Retry-After'));
        await response.body?.cancel().catch(() => {});
        return result;
      }
      if (!response.body) return this.failedRefresh(false);
      const reader = response.body.getReader();
      let bytes = 0;
      const chunks: Uint8Array[] = [];
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.length;
        if (bytes > 4096) {
          await reader.cancel().catch(() => {});
          return this.failedRefresh(false);
        }
        chunks.push(next.value);
      }
      rawJson = Buffer.concat(chunks).toString('utf8');
    } catch {
      return this.failedRefresh(true);
    }
    let raw;
    try {
      raw = JSON.parse(rawJson);
    } catch {
      return this.failedRefresh(false);
    }
    if (this.closed) return false;
    const ttl = raw?.ttl_seconds;
    const p = raw?.policy;
    if (
      raw?.version !== 1 ||
      raw.catalog_version !== rules.version ||
      !Number.isInteger(ttl) ||
      ttl <= 0 ||
      ttl > 60 ||
      !p ||
      !['observe', 'enforce'].includes(p.mode) ||
      !['flag', 'off'].includes(p.detect) ||
      !rules.actions.every((action) => ['off', 'ask', 'deny'].includes(p[action]))
    )
      return this.failedRefresh(false);
    const previous = this.policy?.value;
    const unchanged =
      previous &&
      previous.mode === p.mode &&
      previous.detect === p.detect &&
      rules.actions.every((key) => previous[key] === p[key]);
    this.policy = { value: unchanged ? previous : p, until: performance.now() + ttl * 1000 };
    this.transientFailure = false;
    this.failedRefreshes = 0;
    this.retryAt = 0;
    return true;
  }

  private current() {
    const cached = this.policy;
    const grace = this.transientFailure ? POLICY_GRACE_MS : 0;
    return cached && cached.until + grace > performance.now() ? cached.value : undefined;
  }

  private lineage(span: Span, source: Source, parents: readonly Evidence[] = []) {
    const supplied = parents.slice(0, 16);
    const valid = supplied.filter((p) => this.evidence.has(p) && p.traceId === span.traceId);
    const ids = [...new Set(valid.map((p) => p.spanId))];
    const incomplete = valid.length !== parents.length;
    // A foreign trace cannot supply a link or establish trust, but its known untrusted data still taints this call.
    const untrusted = supplied.some((p) => this.evidence.get(p) === 'untrusted');
    const inherited = valid.map((p) => this.evidence.get(p));
    const own = rules.sources[source] ?? 'unknown';
    const trust: Trust =
      own === 'untrusted' || untrusted
        ? 'untrusted'
        : incomplete || inherited.includes('unknown')
          ? 'unknown'
          : own === 'trusted' || valid.length
            ? 'trusted'
            : 'unknown';
    return {
      source: Object.hasOwn(rules.sources, source) ? source : 'unknown',
      parents: ids,
      incomplete,
      trust,
    };
  }

  private record(span: Span, metadata: object) {
    span.setAttribute(ATTR, JSON.stringify(metadata));
  }
  private reference(span: Span, trust: Trust): Evidence {
    const evidence = Object.freeze({ traceId: span.traceId, spanId: span.spanId });
    this.evidence.set(evidence, trust);
    return evidence;
  }

  source(
    name: string,
    source: Source,
    content?: unknown,
    parents: readonly Evidence[] = [],
  ): Evidence {
    return this.tracer.withSpan(name, { kind: 'retrieval' }, (span) => {
      const lineage = this.lineage(span, source, parents);
      const reported =
        lineage.trust === 'untrusted' && (this.current() ?? DEFAULT).detect === 'flag'
          ? signals(rules.prompt, textOf(content), 'indirect_injection')
          : [];
      this.record(span, { ...lineage, signals: reported });
      span.setOutput(content);
      return this.reference(span, lineage.trust);
    });
  }

  private prepare(span: Span, call: GuardCall) {
    const policy = this.current();
    const effective = policy ?? DEFAULT;
    const enforce = this.options.enforce === true && (!policy || policy.mode === 'enforce');
    const lineage = this.lineage(
      span,
      call.source ?? (call.action === 'model' ? 'model' : 'tool'),
      call.sources,
    );
    const metadata = { ...lineage, operation: call.action };
    // With an allowlist, any wrapped call that names a destination is checked, not only egress (design #15).
    // An unapproved host follows the egress policy whatever the call's action. No allowlist: unchanged from 0.2.0.
    const checkDestination =
      this.approvedDestinations !== undefined &&
      (call.action === 'egress' || call.destination !== undefined);
    const destination =
      call.destination || checkDestination
        ? destinationPayload(call.destination ?? {}, 'attempted')
        : undefined;
    const destinationDenied =
      checkDestination && (!destination?.host || !this.approvedDestinations!.has(destination.host));
    const markDispatched = () => {
      if (destination)
        span.setAttribute(
          SECURITY_ATTRIBUTE,
          JSON.stringify({ destination: { ...destination, state: 'dispatched' } }),
        );
    };
    if (destination) span.setAttribute(SECURITY_ATTRIBUTE, JSON.stringify({ destination }));
    const stamp = (decision?: string, reported: Signal[] = []) =>
      this.record(span, {
        ...metadata,
        decision,
        signals: effective.detect === 'flag' ? reported : [],
      });
    if (call.signal?.aborted) {
      stamp('denied');
      throw new RuntimeGuardError('cancelled');
    }
    if (!policy && enforce) {
      stamp('policy_unavailable');
      throw new RuntimeGuardError('policy_unavailable');
    }
    if (!actions.has(call.action)) {
      stamp('blocked');
      throw new RuntimeGuardError('invalid_action');
    }
    let payload: unknown;
    const rule = effective[call.action];
    // For egress the destination check is part of the action's own match below.
    const destinationDecision =
      call.action === 'egress' ? 'allow' : decide(destinationDenied, effective.egress, enforce);
    try {
      payload = safeSnapshot(call.input);
    } catch {
      if (enforce && rule !== 'off') {
        stamp('blocked');
        throw new RuntimeGuardError('input_unavailable');
      }
      if (destinationDecision !== 'allow') stamp(stampFor(destinationDecision));
      if (destinationDecision === 'deny') throw new RuntimeGuardError('blocked');
      return {
        payload: call.input,
        lineage,
        stamp,
        reports: [] as Signal[],
        decision: destinationDecision,
        policy,
        markDispatched,
        destinationDenied,
      };
    }
    if (enforce && this.tracer.options.captureContent) span.data.input = payload;
    const context = messages(payload, true);
    const userText = context.length
      ? textOf(
          context.filter((m) => m.role === 'user').map((m) => m.content),
          true,
        )
      : lineage.source === 'user'
        ? textOf(payload, true)
        : '';
    const model = call.action === 'model';
    const reports = model ? signals(rules.prompt, userText, 'direct_injection') : [];
    if (model && lineage.trust === 'untrusted') {
      const contextText = context.length
        ? textOf(
            context.filter((m) => m.role !== 'system').map((m) => m.content),
            true,
          )
        : textOf(payload, true);
      reports.push(
        ...signals(rules.prompt, contextText, 'indirect_injection').map((signal) => ({
          ...signal,
          field: 'input' as const,
        })),
      );
    }
    const matches = model ? reports.length > 0 : lineage.trust !== 'trusted' || destinationDenied;
    const decision = stricter(decide(matches, rule, enforce), destinationDecision);
    stamp(stampFor(decision), reports);
    if (decision === 'deny') throw new RuntimeGuardError('blocked');
    return {
      payload: enforce ? payload : call.input,
      lineage,
      stamp,
      reports,
      decision,
      policy,
      markDispatched,
      destinationDenied,
    };
  }

  private finish<T>(
    span: Span,
    call: GuardCall,
    prepared: ReturnType<RuntimeGuard['prepare']>,
    value: T,
  ) {
    const { lineage, reports, stamp, decision } = prepared;
    if (call.action === 'model') {
      const output = textOf(value);
      reports.push(...signals(rules.output, output, 'jailbreak_output'));
      const normalizedOutput = normalized(output);
      const baselines = [
        this.baseline,
        ...messages(prepared.payload)
          .filter((m) => m.role === 'system')
          .slice(0, 4)
          .map((m) => normalized(textOf(m.content))),
      ];
      if (baselines.some((s) => s.length >= 80 && normalizedOutput.includes(s)))
        reports.push({ kind: 'system_prompt_leak', label: 'system_prompt_overlap' });
    }
    stamp(decision === 'ask' ? 'approved' : decision === 'allow' ? undefined : decision, reports);
    return { value, evidence: this.reference(span, lineage.trust) };
  }

  runSync<T>(name: string, call: GuardCall, invoke: (input: unknown) => T) {
    return this.tracer.withSpan(
      name,
      { kind: call.action === 'model' ? 'llm' : 'tool', input: call.input },
      (span) => {
        const p = this.prepare(span, call);
        if (p.decision === 'ask') {
          p.stamp('denied', p.reports);
          throw new RuntimeGuardError('approval_required');
        }
        p.markDispatched();
        return this.finish(span, call, p, invoke(p.payload));
      },
    );
  }

  async run<T>(name: string, call: GuardCall, invoke: (input: unknown) => T | Promise<T>) {
    return this.tracer.withSpan(
      name,
      { kind: call.action === 'model' ? 'llm' : 'tool', input: call.input },
      async (span) => {
        const p = this.prepare(span, call);
        if (p.decision === 'ask') {
          this.tracer.enqueue({ ...span.data, ended_at: null });
          const approval = {
            id: randomUUID(),
            action: call.action,
            trust: p.lineage.trust,
            signals: [
              ...p.reports.map((s) => s.label),
              ...(p.destinationDenied ? ['destination_not_approved'] : []),
            ],
            traceId: span.traceId,
            spanId: span.spanId,
            parents: p.lineage.parents,
          };
          if (
            !(await this.requestApproval(approval, call.signal)) ||
            this.current() !== p.policy ||
            call.signal?.aborted
          ) {
            p.stamp('denied', p.reports);
            throw new RuntimeGuardError('approval_denied');
          }
          p.stamp('approved', p.reports);
        }
        p.markDispatched();
        return this.finish(span, call, p, await invoke(p.payload));
      },
    );
  }

  private async requestApproval(approval: Approval, signal?: AbortSignal) {
    if (!this.options.approve || signal?.aborted) return false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    const timeoutMs = Math.max(1, Math.min(this.options.timeoutMs ?? 30_000, 30_000));
    const expires = performance.now() + timeoutMs;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.options.approve!(approval)),
        new Promise<boolean>((resolve) => {
          abort = () => resolve(false);
          signal?.addEventListener('abort', abort, { once: true });
          deadline = setTimeout(abort, timeoutMs);
        }),
      ]);
      return result === true && performance.now() <= expires;
    } catch {
      return false;
    } finally {
      clearTimeout(deadline);
      if (abort) signal?.removeEventListener('abort', abort);
    }
  }
}
