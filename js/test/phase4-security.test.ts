import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { RuntimeGuard, RuntimeGuardError, Tracer, securityRunAttributes } from '../src/index.js';

const fixture = JSON.parse(
  readFileSync(new URL('../../contract/phase4-security-cases.json', import.meta.url), 'utf8'),
);
const attr = 'cloudbyte.security.v1';

test('Phase 4 shared metadata uses the same HMAC domains and contains no raw identifier or prompt', () => {
  const attributes = securityRunAttributes({
    secret: fixture.secret,
    endUserId: fixture.value,
    sessionId: fixture.value,
    systemPrompt: fixture.value,
    model: 'demo-model',
    tools: ['b', 'a', 'b'],
  });
  const row = JSON.parse(attributes[attr]);
  assert.equal(row.end_user, fixture.end_user);
  assert.equal(row.session, fixture.session);
  assert.deepEqual(row.config, {
    model: 'demo-model',
    tools: ['a', 'b'],
    system_prompt: fixture.system_prompt,
  });
  assert(!attributes[attr].includes(fixture.value));
});

test('Phase 4 shared destination handling gates dispatch and only exports a DNS host', async () => {
  const tracer = new Tracer({ disabled: true, captureContent: false });
  const guard = new RuntimeGuard(tracer, { enforce: true, approvedDestinations: ['example.com'] });
  Object.assign(guard, {
    policy: {
      value: { mode: 'enforce', detect: 'flag', egress: 'deny' },
      until: performance.now() + 30_000,
    },
  });
  const sent: string[] = [];
  tracer.enqueue = (span) => {
    const encoded = span.attributes?.[attr];
    if (typeof encoded === 'string') sent.push(encoded);
  };
  try {
    for (const entry of fixture.destinations) {
      const before = sent.length;
      tracer.withSpan('demo', { kind: 'agent' }, () => {
        const source = guard.source('trusted fixture', 'local');
        let calls = 0;
        const invoke = () =>
          guard.runSync(
            'fixture',
            {
              action: entry.action,
              input: {},
              sources: [source],
              ...(entry.url ? { destination: { url: entry.url } } : {}),
            },
            () => {
              calls++;
            },
          );
        if (entry.decision === 'allow') invoke();
        else
          assert.throws(
            invoke,
            (error) => error instanceof RuntimeGuardError && error.code === 'blocked',
          );
        assert.equal(calls, entry.decision === 'allow' ? 1 : 0);
      });
      if (!entry.url) {
        assert.equal(sent.length, before, `${entry.action} without a destination records none`);
        continue;
      }
      const encoded = sent.at(-1)!;
      const { destination } = JSON.parse(encoded);
      assert.equal(destination.host, entry.host);
      assert.equal(destination.state, entry.decision === 'allow' ? 'dispatched' : 'attempted');
      assert(!encoded.includes('/'));
    }
  } finally {
    guard.close();
    await tracer.shutdown();
  }
});

const captureErrors = <T>(run: () => T): [T, string[]] => {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(' '));
  };
  try {
    return [run(), errors];
  } finally {
    console.error = original;
  }
};

test('Phase 4 shared allowlist parsing never throws and warns about entries it ignores', async () => {
  const tracer = new Tracer({ disabled: true });
  try {
    for (const entry of fixture.allowlists) {
      const [guard, errors] = captureErrors(
        () =>
          new RuntimeGuard(tracer, {
            approvedDestinations: entry.input as unknown as readonly string[],
          }),
      );
      try {
        const hosts = (guard as unknown as { approvedDestinations: Set<string> })
          .approvedDestinations;
        assert.deepEqual([...hosts].sort(), entry.hosts, entry.name);
        assert.equal(
          errors.some((line) => line.includes('approved destination')),
          entry.warns,
          entry.name,
        );
      } finally {
        guard.close();
      }
    }
  } finally {
    await tracer.shutdown();
  }
});

test('Phase 4 fingerprints skip a short secret with a warning and hash lone surrogates as U+FFFD', () => {
  const cases = fixture.fingerprint_errors;
  const [attributes, errors] = captureErrors(() =>
    securityRunAttributes({
      secret: cases.short_secret,
      endUserId: fixture.value,
      sessionId: fixture.value,
      systemPrompt: fixture.value,
      model: 'demo-model',
    }),
  );
  const row = JSON.parse(attributes[attr]);
  assert.equal(row.end_user, undefined);
  assert.equal(row.session, undefined);
  assert.equal(row.config.system_prompt, undefined);
  assert.equal(row.config.model, 'demo-model');
  assert(errors.some((line) => line.includes('secret of at least 32 bytes')));
  const surrogate = JSON.parse(
    securityRunAttributes({ secret: fixture.secret, endUserId: cases.lone_surrogate_value })[attr],
  );
  assert.equal(surrogate.end_user, cases.lone_surrogate_end_user);
});
