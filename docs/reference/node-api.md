# Node.js API reference

Package `cloudbyte-tracer`, version 0.3.0. ES module and CommonJS builds with TypeScript declarations. Every name below is exported from the package root:

```js
import { init, withSpan, trace, flush, shutdown } from 'cloudbyte-tracer';
```

```js
const { init } = require('cloudbyte-tracer');
```

Tracing functions never throw into your code because of the SDK; internal failures are reported on stderr with the prefix `cloudbyte_tracer:`. Errors thrown by **your** callbacks propagate unchanged. The runtime guard deliberately throws `RuntimeGuardError` to stop a call.

| Name | Kind | Since |
| --- | --- | --- |
| [`init`](#init) | function | 0.1.0 |
| [`getTracer`](#gettracer) | function | 0.1.0 |
| [`withSpan`](#withspan) | function | 0.1.0 |
| [`trace`](#trace) | function | 0.1.0 |
| [`flush`](#flush) | function | 0.1.0 |
| [`shutdown`](#shutdown) | function | 0.1.0 |
| [`version`](#version) | string | 0.1.0 |
| [`Tracer`](#tracer) | class | 0.1.0 |
| [`Span`](#span) | class | 0.1.0 |
| [`RuntimeGuard`](#runtimeguard) | class | 0.3.0 |
| [`RuntimeGuardError`](#runtimeguarderror) | class | 0.3.0 |
| [`securityRunAttributes`](#securityrunattributes) | function | 0.3.0 |
| [`securityToolAttributes`](#securitytoolattributes) | function | 0.3.0 |
| [Types](#types) | TypeScript types | 0.1.0 / 0.3.0 |

(`RuntimeGuard` and its types first appeared in 0.2.0, which was not published.)

## Module functions

### `init`

```ts
function init(options?: TracerOptions): Tracer
```

Creates a [`Tracer`](#tracer), makes it the default for the module-level functions, and returns it. A previous default tracer is shut down (without waiting). Options: [`TracerOptions`](#traceroptions).

```js
import { init } from 'cloudbyte-tracer';

const tracer = init({ serviceName: 'my-agent' });
await tracer.shutdown();
```

### `getTracer`

```ts
function getTracer(): Tracer
```

Returns the default tracer, creating one from the environment (`new Tracer()`) if `init()` has not been called.

### `withSpan`

```ts
function withSpan<T>(name: string, options: SpanOptions, fn: (span: Span) => T): T
```

[`Tracer.withSpan`](#tracerwithspan) on the default tracer.

```js
import { init, withSpan, shutdown } from 'cloudbyte-tracer';

init();
const total = withSpan('add', { kind: 'tool' }, () => 2 + 3);
console.log(total);
await shutdown();
```

### `trace`

```ts
function trace<F extends (...args: any[]) => any>(fn: F, options?: SpanOptions & { name?: string }): F
```

Returns a wrapper with the same signature as `fn` that runs each call inside a span of the default tracer, resolved at call time. The wrapper preserves `this`, arguments and return value (including promises). The span name is `options.name`, else `fn.name`. Arguments and return values are not recorded; `options.input` is recorded on every call.

```js
import { init, shutdown, trace } from 'cloudbyte-tracer';

const add = trace((a, b) => a + b, { name: 'add', kind: 'tool' });
init();
console.log(add(2, 3));
await shutdown();
```

### `flush`

```ts
function flush(timeout?: number): Promise<boolean>
```

[`Tracer.flush`](#tracerflush) on the default tracer. `timeout` in milliseconds, default `5000`.

### `shutdown`

```ts
function shutdown(timeout?: number): Promise<void>
```

Shuts down the default tracer, if there is one. `timeout` in milliseconds, default `5000`.

### `version`

```ts
const version: string
```

The package version, for example `'0.3.0'`.

## `Tracer`

```ts
class Tracer {
  constructor(options?: TracerOptions);
  readonly options: TracerOptions;
  withSpan<T>(name: string, options: SpanOptions, fn: (span: Span) => T): T;
  trace<F extends (...args: any[]) => any>(fn: F, options?: SpanOptions & { name?: string }): F;
  flush(timeout?: number): Promise<boolean>;
  shutdown(timeout?: number): Promise<void>;
}
```

Creates spans and sends them to CloudByte. The constructor resolves options against the environment (`options` holds the resolved values: `apiKey`, `baseUrl` and `captureContent` filled in), validates them, and registers a `process.on('beforeExit')` handler that flushes. Creating a `Tracer` directly does not make it the default; use [`init`](#init) for that.

The instance also exposes `transport`, `bridge` and `enqueue(span)`. These are internal and not covered by semantic versioning.

### `Tracer.withSpan`

Runs `fn` inside a new span and returns its result.

- If `fn` returns a promise (or thenable), the span ends when it settles, and `withSpan` returns a promise for the same value or rejection.
- If `fn` throws or the promise rejects, the span records the error (`type` = `error.name`, or `'Error'` for non-`Error` values) and the error is rethrown unchanged.
- Otherwise the span gets status `ok` unless you set another.

The parent is `options.parent` if it belongs to this tracer, else the active span; without either, the span is a root and starts a new run. `options` is required; pass `{}` for defaults. See [`SpanOptions`](#spanoptions).

```js
import { init } from 'cloudbyte-tracer';

const tracer = init();
const answer = await tracer.withSpan('ask', { kind: 'agent', input: { q: 'hi' } }, async (span) => {
  span.setOutput('hello');
  return 'hello';
});
console.log(answer);
await tracer.shutdown();
```

### `Tracer.trace`

Like the module-level [`trace`](#trace), bound to this tracer.

### `Tracer.flush`

```ts
flush(timeout = 5000): Promise<boolean>
```

Sends everything queued and resolves to `true` when the queue has drained, or `false` if `timeout` ms passed first. Resolves to `true` immediately for a stopped or disabled tracer. With `debug`, a timeout prints `flush timed out`.

### `Tracer.shutdown`

```ts
shutdown(timeout = 5000): Promise<void>
```

Flushes for up to `timeout` ms, removes auto-capture instrumentation, shuts down the SDK's private OpenTelemetry provider, then stops: remaining copies are dropped and later spans are not sent. Idempotent.

## `Span`

Created by `withSpan` and `trace`; do not construct it yourself.

| Member | Type | Description |
| --- | --- | --- |
| `traceId` | `string` (getter) | 32 hex characters, shared by the run. |
| `spanId` | `string` (getter) | 16 hex characters. |
| `parentSpanId` | `string \| null \| undefined` (getter) | `null` for a root span. |
| `setOutput(value: unknown)` | `void` | Sets the output. Ignored when content capture is off. |
| `setModel(model: string)` | `void` | Sets the model name, cut to 200 characters. |
| `setUsage(usage)` | `void` | `usage` is `{ input_tokens?, output_tokens?, cache_read_tokens?, cache_write_tokens? }`, merged into earlier values. Non-integers and negative values are dropped when sending; values are clamped to 2,147,483,647. |
| `setAttribute(key: string, value: unknown)` | `void` | Sets one attribute. Arrays, `null` and objects with their own string form (such as `Date`) are converted with `String()`; a plain object, which would become `[object Object]`, is dropped with a warning on stderr. Values that are not strings, booleans or finite numbers are dropped when sending. |
| `setStatus(status: Status)` | `void` | `'ok'`, `'error'` or `'unset'`; others are ignored. Does not change a recorded error. |
| `recordError(error: unknown)` | `void` | Sets status `'error'` and the error's `type` (`error.name`, or `'Error'`) and `message`. Does not throw. |

The span also exposes `data` (the wire representation), `options`, `tracer` and `otelSpan`. These are internal.

```js
import { init } from 'cloudbyte-tracer';

const tracer = init();
tracer.withSpan('call_model', { kind: 'llm' }, (span) => {
  span.setModel('gpt-4o-mini');
  span.setOutput('hi');
  span.setUsage({ input_tokens: 3, output_tokens: 1 });
  span.setAttribute('temperature', 0);
  span.setStatus('ok');
  console.log(span.traceId, span.spanId, span.parentSpanId);
});
await tracer.shutdown();
```

## `RuntimeGuard`

> Requires 0.3.0. Guide: [Runtime guard](../runtime-guard.md).

```ts
class RuntimeGuard {
  constructor(tracer: Tracer, options?: {
    enforce?: boolean;
    approve?: (approval: Approval) => boolean | Promise<boolean>;
    timeoutMs?: number;
    systemPrompt?: string;
    approvedDestinations?: readonly string[];
  });
  refresh(): Promise<boolean>;
  close(): void;
  source(name: string, source: Source, content?: unknown, parents?: readonly Evidence[]): Evidence;
  runSync<T>(name: string, call: GuardCall, invoke: (input: unknown) => T): { value: T; evidence: Evidence };
  run<T>(name: string, call: GuardCall, invoke: (input: unknown) => T | Promise<T>): Promise<{ value: Awaited<T>; evidence: Evidence }>;
}
```

| Option | Default | Description |
| --- | --- | --- |
| `enforce` | `false` | Opt in to enforcement. Only `true` enables it; effective only when the policy mode is also `enforce`. |
| `approve` | none | Called for held calls in `run`. Must resolve to exactly `true` to approve. |
| `timeoutMs` | `30000` | Approval timeout, clamped to 1 to 30,000 ms. |
| `systemPrompt` | none | Kept in memory (first 8,192 characters) to detect system-prompt leaks. Never sent. |
| `approvedDestinations` | none | Hostname allowlist. See [Destination allowlist](../agent-security.md#destination-allowlist). |

The constructor starts loading the policy immediately. Its refresh timer is unref'd, so it does not keep the process alive.

| Method | Description |
| --- | --- |
| `refresh()` | Fetches the policy now (2-second timeout); resolves to `true` when a valid policy was loaded. Concurrent calls share one request. Resolves to `false` without a request when closed, when the tracer is disabled or has no key, when the base URL is neither `https` nor `http` on a loopback host, or during back-off. |
| `close()` | Stops refreshing and drops the cached policy. |
| `source(name, source, content?, parents = [])` | Records a `retrieval` span with `content` as output and returns its `Evidence`. |
| `runSync(name, call, invoke)` | Checks the call and, if allowed, calls `invoke(input)` synchronously. A call that needs approval throws `RuntimeGuardError('approval_required')`. |
| `run(name, call, invoke)` | Checks the call, asks `approve` for held calls, then awaits `invoke(input)`. Throws `RuntimeGuardError('approval_denied')` if approval is not granted. |

Both wrappers open a span named `name` (kind `llm` for action `model`, else `tool`) with `call.input` as its input, and pass `invoke` the input to send: a validated copy under enforcement, else the original.

```js
import { init, RuntimeGuard } from 'cloudbyte-tracer';

const tracer = init();
const guard = new RuntimeGuard(tracer);

await tracer.withSpan('turn', { kind: 'agent' }, async () => {
  const question = guard.source('question', 'user', "What's the weather in Paris?");
  const { value, evidence } = await guard.run(
    'weather_api',
    { action: 'egress', input: { city: 'Paris' }, sources: [question] },
    async () => ({ temp_c: 18 }),
  );
  console.log(value, evidence.spanId);
});

guard.close();
await tracer.shutdown();
```

## `RuntimeGuardError`

```ts
class RuntimeGuardError extends Error {
  readonly code: string;
  constructor(code: string);
}
```

Thrown to stop a call. `name` is `'RuntimeGuardError'` and `message` is `Runtime guard: <code>`. Codes: `blocked`, `approval_required`, `approval_denied`, `policy_unavailable`, `input_unavailable`, `invalid_action`, `cancelled`. See [Errors](../runtime-guard.md#errors).

## `securityRunAttributes`

> Requires 0.3.0. Guide: [Run attributes](../agent-security.md#run-attributes).

```ts
function securityRunAttributes(options?: {
  secret?: string;
  endUserId?: string;
  sessionId?: string;
  systemPrompt?: string;
  model?: string;
  tools?: readonly string[];
  frameworks?: boolean;
}): { 'cloudbyte.security.v1': string }
```

Returns the attribute map for a root `agent` span. Same rules as the Python [`security_run_attributes`](python-api.md#security_run_attributes); `frameworks: true` reports `openai`, `@anthropic-ai/sdk`, `@langchain/core`, `@langchain/langgraph`, `@google/genai` and `ai`, resolved from `process.cwd()`.

```js
import { securityRunAttributes } from 'cloudbyte-tracer';

console.log(
  securityRunAttributes({ secret: 'x'.repeat(32), endUserId: 'user-1', model: 'gpt-4o-mini', tools: ['search'] }),
);
```

## `securityToolAttributes`

> Requires 0.3.0. Guide: [Tool attributes](../agent-security.md#tool-attributes).

```ts
function securityToolAttributes(options?: {
  destination?: Destination;
  dispatched?: boolean; // default true
  denied?: boolean; // default false
}): { 'cloudbyte.security.v1': string }
```

```js
import { securityToolAttributes } from 'cloudbyte-tracer';

console.log(
  securityToolAttributes({ destination: { url: 'https://api.example.com/v1/items?id=1', provider: 'example' } }),
);
// { 'cloudbyte.security.v1': '{"destination":{"host":"api.example.com","provider":"example","state":"dispatched"}}' }
```

## Types

All types are exported for TypeScript (`import type { ... } from 'cloudbyte-tracer'`).

### `TracerOptions`

```ts
interface TracerOptions {
  apiKey?: string;
  baseUrl?: string;
  captureContent?: boolean;
  disabled?: boolean;
  redact?: (value: unknown, field: string, span: Readonly<WireSpan>) => unknown;
  serviceName?: string;
  autoCapture?: boolean | Array<'openai' | 'anthropic' | 'langchain'>;
  debug?: boolean;
  flushInterval?: number; // ms, default 1000
  timeout?: number; // ms per HTTP attempt, default 5000
  retryDelays?: number[]; // ms, default [500, 1000, 2000]
  tracerProvider?: TracerProviderLike | ((processor: SpanProcessorLike) => TracerProviderLike);
  modules?: { openai?: unknown; anthropic?: unknown; langchain?: unknown };
}
```

Descriptions and defaults: [Configuration](../configuration.md#nodejs-options).

### `SpanOptions`

```ts
interface SpanOptions {
  kind?: Kind; // default 'custom'; unknown values become 'custom'
  input?: unknown;
  model?: string;
  attributes?: Record<string, unknown>;
  parent?: Span;
}
```

### `Kind` and `Status`

```ts
type Kind = 'agent' | 'llm' | 'tool' | 'retrieval' | 'custom';
type Status = 'ok' | 'error' | 'unset';
```

### `WireSpan`

The JSON shape of one span copy, as sent and as passed to `redact`. See the [HTTP API reference](http-api.md#span-object).

```ts
interface WireSpan {
  trace_id: string;
  span_id: string;
  parent_span_id?: string | null;
  name: string;
  kind: Kind;
  started_at: string;
  ended_at?: string | null;
  status?: Status;
  input?: unknown;
  output?: unknown;
  input_truncated?: boolean;
  output_truncated?: boolean;
  model?: string;
  usage?: Record<string, number>;
  attributes?: Record<string, unknown>;
  error?: { type: string; message: string };
}
```

### `SpanProcessorLike` and `TracerProviderLike`

Structural types for OpenTelemetry objects, so that the SDK's types do not require OpenTelemetry to be installed.

```ts
interface SpanProcessorLike {
  onStart(span: any, parentContext?: any): void;
  onEnd(span: any): void;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}
interface TracerProviderLike {
  getTracer(name: string, version?: string, options?: any): any;
  addSpanProcessor?(processor: SpanProcessorLike): void;
}
```

### Guard types (0.3.0)

```ts
type GuardAction = 'model' | 'egress' | 'credential_read' | 'configuration_write' | 'destructive_tool';

type Source =
  | 'user' | 'system' | 'local'
  | 'web' | 'email' | 'document' | 'retrieval' | 'external_tool'
  | 'model' | 'tool' | 'unknown';

type Evidence = Readonly<{ spanId: string; traceId: string }>;

type GuardCall = {
  action: GuardAction;
  input: unknown;
  sources?: readonly Evidence[];
  source?: Source;
  signal?: AbortSignal;
  destination?: Destination;
};

type Approval = Readonly<{
  id: string;
  action: GuardAction;
  trust: 'trusted' | 'untrusted' | 'unknown';
  signals: string[];
  traceId: string;
  spanId: string;
  parents: string[];
}>;

type Destination = { url?: string; provider?: string; region?: string };
```

`Evidence` objects are only honoured by the guard that issued them; an object with the same shape built by hand is treated as unknown.

## Environment variables

`CLOUDBYTE_AGENT_KEY`, `CLOUDBYTE_BASE_URL`, `CLOUDBYTE_CAPTURE_CONTENT`, `CLOUDBYTE_DISABLED`. See [Configuration](../configuration.md#environment-variables).
