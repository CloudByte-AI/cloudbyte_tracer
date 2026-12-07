import { test } from 'node:test';
import assert from 'node:assert/strict';
import OpenAI from 'openai';
import { Tracer } from '../src/core.js';
import { fakeServer, KEY, final } from './helpers.js';

/** Runs `fn` with console.error captured; returns the lines it printed. */
async function captureStderr(fn: () => unknown): Promise<string[]> {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    await fn();
  } finally {
    console.error = original;
  }
  return lines;
}

test('setAttribute drops plain objects with a warning and keeps other values', async () => {
  const s = await fakeServer(),
    t = new Tracer({ apiKey: KEY, baseUrl: s.url, flushInterval: 30000 });
  try {
    const lines = await captureStderr(() =>
      t.withSpan('step', {}, (span) => {
        span.setAttribute('meta', { a: 1 });
        span.setAttribute('bare', Object.create(null));
        span.setAttribute('list', ['a', 'b']);
        span.setAttribute('none', null);
        span.setAttribute('count', 3);
        span.setAttribute('ok', true);
        span.setAttribute('label', 'gold');
      }),
    );
    await t.flush();
    assert.deepEqual(final(s.spans(), 'step').attributes, {
      list: 'a,b',
      none: 'null',
      count: 3,
      ok: true,
      label: 'gold',
    });
    assert.deepEqual(lines, [
      "cloudbyte_tracer: ignoring attribute 'meta' on span 'step': objects cannot be stored as attribute values; serialise it first, for example with JSON.stringify",
      "cloudbyte_tracer: ignoring attribute 'bare' on span 'step': objects cannot be stored as attribute values; serialise it first, for example with JSON.stringify",
    ]);
  } finally {
    await t.shutdown();
    await s.close();
  }
});

test('a redirect is refused once, without retries, with a hint', async () => {
  const s = await fakeServer();
  s.setStatus(302);
  const t = new Tracer({
    apiKey: KEY,
    baseUrl: s.url,
    flushInterval: 30000,
    retryDelays: [0, 0, 0],
  });
  try {
    const lines = await captureStderr(async () => {
      t.withSpan('root', {}, () => {});
      await t.flush();
    });
    assert.equal(s.bodies.length, 1);
    assert.deepEqual(lines, [
      'cloudbyte_tracer: server refused 2 span(s) (HTTP 302, not retried): redirects are not followed; set the base URL to the final address',
    ]);
  } finally {
    await t.shutdown();
    await s.close();
  }
});

test('a 4xx refusal is reported without debug and not retried', async () => {
  const s = await fakeServer();
  s.setStatus(400);
  const t = new Tracer({ apiKey: KEY, baseUrl: s.url, flushInterval: 30000, retryDelays: [0] });
  try {
    const lines = await captureStderr(async () => {
      t.withSpan('root', {}, () => {});
      await t.flush();
    });
    assert.equal(s.bodies.length, 1);
    assert.deepEqual(lines, [
      'cloudbyte_tracer: server refused 2 span(s) (HTTP 400, not retried): request refused',
    ]);
  } finally {
    await t.shutdown();
    await s.close();
  }
});

test('rejections are summarised once per batch without debug', async () => {
  const s = await fakeServer();
  s.setReply({
    accepted: 1,
    rejected: [
      { index: 0, error: 'name must be 1 to 200 characters' },
      { index: 2, error: 'ended_at is before started_at' },
    ],
  });
  const t = new Tracer({ apiKey: KEY, baseUrl: s.url, flushInterval: 30000 });
  try {
    const lines = await captureStderr(async () => {
      t.withSpan('root', {}, () => t.withSpan('child', {}, () => {}));
      await t.flush();
    });
    assert.deepEqual(lines, [
      'cloudbyte_tracer: server rejected 2 of 3 span(s) in a batch (first: name must be 1 to 200 characters); turn on debug to list each',
    ]);
  } finally {
    await t.shutdown();
    await s.close();
  }
});

test('rejections are listed with debug', async () => {
  const s = await fakeServer();
  s.setReply({ accepted: 1, rejected: [{ index: 0, error: 'name must be 1 to 200 characters' }] });
  const t = new Tracer({ apiKey: KEY, baseUrl: s.url, flushInterval: 30000, debug: true });
  try {
    const lines = await captureStderr(async () => {
      t.withSpan('root', {}, () => {});
      await t.flush();
    });
    assert.deepEqual(lines, [
      'cloudbyte_tracer: server rejected 1 of 2 span(s) in a batch (first: name must be 1 to 200 characters)',
      'cloudbyte_tracer: server rejected span at batch index 0: name must be 1 to 200 characters',
    ]);
  } finally {
    await t.shutdown();
    await s.close();
  }
});

test('nothing is printed when every span is accepted', async () => {
  const s = await fakeServer(),
    t = new Tracer({ apiKey: KEY, baseUrl: s.url, flushInterval: 30000 });
  try {
    const lines = await captureStderr(async () => {
      t.withSpan('root', {}, () => {});
      await t.flush();
    });
    assert.deepEqual(lines, []);
  } finally {
    await t.shutdown();
    await s.close();
  }
});

test('a second auto-capture tracer says auto-capture is already owned', async () => {
  const s = await fakeServer();
  let first: Tracer | undefined, second: Tracer | undefined;
  try {
    const lines = await captureStderr(() => {
      const options = {
        apiKey: KEY,
        baseUrl: s.url,
        autoCapture: ['openai' as const],
        modules: { openai: OpenAI },
      };
      first = new Tracer(options);
      second = new Tracer(options);
    });
    assert.ok(first?.bridge);
    assert.equal(second?.bridge, undefined);
    assert.deepEqual(lines, [
      'cloudbyte_tracer: auto-capture unavailable: another tracer in this process already owns it; this tracer traces manually only',
    ]);
  } finally {
    await second?.shutdown();
    await first?.shutdown();
    await s.close();
  }
});

test('an invalid baseUrl is named without echoing it', async () => {
  const lines = await captureStderr(async () => {
    const t = new Tracer({ apiKey: KEY, baseUrl: 'https://user:hunter2@example.com' });
    assert.equal(t.transport.disabled, true);
    await t.shutdown();
  });
  assert.deepEqual(lines, [
    'cloudbyte_tracer: tracing disabled: invalid configuration: baseUrl must be an http:// or https:// URL without credentials, query or fragment',
  ]);
});
