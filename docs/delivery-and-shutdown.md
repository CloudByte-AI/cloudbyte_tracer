# Delivery and shutdown

The SDK sends spans in the background so that tracing never slows down or breaks your application. This page explains when spans are sent, what happens when sending fails, and what your process must do before it exits.

- [How spans are sent](#how-spans-are-sent)
- [Send order](#send-order)
- [Failures and retries](#failures-and-retries)
- [Flush and shutdown](#flush-and-shutdown)
- [Process exit and signals](#process-exit-and-signals)
- [Serverless functions](#serverless-functions)
- [Batch jobs](#batch-jobs)
- [Forked processes and workers](#forked-processes-and-workers)
- [Authentication failures](#authentication-failures)
- [Delivery guarantees](#delivery-guarantees)

## How spans are sent

1. When a span copy is ready (a root's start, or any span's end), the SDK applies your content settings and redaction, serialises it to JSON and appends it to an in-memory queue. This never waits for the network.
2. A background sender takes copies from the queue in batches and posts each batch to `POST {base_url}/v1/agent-spans`.
3. The server answers with how many spans it accepted and which it rejected.

| | Python | Node |
| --- | --- | --- |
| Sender | Daemon thread `cloudbyte-trace-sender` | The event loop. The batch timer is unref'd, so a queue waiting for its timer does not keep the process alive. |
| When a batch is posted | After `flush_interval` (1 s) from the moment the sender wakes, or as soon as `max_batch` (100) copies are queued | `flushInterval` (1000 ms) after the first copy is queued, or as soon as 500 copies are queued |
| Batch size | At most `max_batch` (≤ 500) copies and about 4 MB | At most 500 copies and about 4 MB |
| Requests in flight | One at a time | One at a time |

A copy is serialised when it is queued, so later changes to the objects you passed as `input` or output are not sent.

## Send order

Since 0.1.1, a root span's end copy, the copy that closes a run, is sent ahead of everything else in the queue. Everything else goes in the order it was queued. When the queue is full, ordinary copies are dropped before run-closing copies.

The effect: if a deadline cuts sending short, the run still shows as finished in CloudByte, with the steps that did not get through missing, rather than staying *running*. The server merges copies by `span_id`, and a start copy that arrives after its end copy changes nothing.

## Failures and retries

| Server answer | What the SDK does | Printed to stderr |
| --- | --- | --- |
| `200` | Done. The response lists any rejected spans by batch index. | One line per batch with rejections: `server rejected N of M span(s) in a batch (first: <reason>)...`. With `debug`, also one line per rejected span with its index and reason. |
| `401` or `403` | Drops the queue and stops this tracer permanently. | `HTTP 401: access denied; not sending further spans` (or 403), once |
| `429` | Waits for `Retry-After` (whole seconds, at most 60; 5 if missing or invalid), then retries. Uses one retry. | Only if the retries run out |
| Other `4xx` (400, 413, ...) | Drops the batch. Not retried, because a repeat cannot succeed. | `server refused N span(s) (HTTP 400, not retried): request refused` |
| `5xx`, timeout or network error | Retries after each delay in `retry_delays` / `retryDelays` (0.5 s, 1 s, 2 s), then drops the batch. | Python: `dropped N span(s) after 4 attempt(s): ...`. Node: `retry budget exhausted; batch dropped`. |
| Redirect (`3xx`) | Not followed, so your key is never sent to another host. Drops the batch without retrying. (Up to 0.3.0, Node retried it as a network error, then dropped it.) | `server refused N span(s) (HTTP 302, not retried): redirects are not followed; set the base URL to the final address` |

The SDK never prints span content, keys or server response bodies.

## Flush and shutdown

| | Python | Node |
| --- | --- | --- |
| Flush | `tracer.flush(timeout=5.0)` blocks until every copy queued before the call is sent or dropped, or the timeout passes. Returns `None`. On timeout prints `flush timed out with N span(s) still unsent`. | `await tracer.flush(timeout = 5000)` resolves to `true` once the queue has drained, or `false` if the timeout passed first. Prints `flush timed out` only with `debug`. |
| Shutdown | `tracer.shutdown()` flushes for up to 5 seconds, then stops the sender thread (waiting up to 2 seconds for it). Idempotent. | `await tracer.shutdown(timeout = 5000)` flushes for up to `timeout` ms, then stops and drops anything left. Idempotent. |
| After shutdown | New spans run normally but are not sent. | Same. |
| Module-level | `cloudbyte_tracer.flush(timeout=5.0)`, `cloudbyte_tracer.shutdown()` act on the tracer from `init()` | `flush(timeout)`, `shutdown(timeout)` act on the tracer from `init()` |

"Sent or dropped" means the SDK has finished with the copies; it is not a guarantee that the server stored them.

Call `shutdown()` once, when your process is about to stop. Call `flush()` when the process will keep running but may be frozen or killed soon, as in serverless functions.

```python
from cloudbyte_tracer import init

tracer = init()
with tracer.span("nightly_report", kind="agent"):
    pass

tracer.flush(timeout=10)  # wait up to 10 seconds
tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init();
await tracer.withSpan('nightly_report', { kind: 'agent' }, async () => {});

const delivered = await tracer.flush(10_000); // wait up to 10 seconds
if (!delivered) console.error('some spans were not sent before the deadline');
await tracer.shutdown();
```

Calling `init()` again replaces the default tracer and shuts the previous one down first.

## Process exit and signals

| Event | Python | Node |
| --- | --- | --- |
| Normal end of the program | `shutdown()` runs automatically (registered with `atexit`). | The `beforeExit` handler starts a flush when the event loop empties. Calling `shutdown()` yourself is more reliable. |
| `sys.exit()` / `process.exit()` | `atexit` runs, so spans are flushed. | `beforeExit` does not fire. Await `shutdown()` before calling `process.exit()`. |
| `SIGTERM`, `SIGINT` (Ctrl+C) | Python's default `SIGTERM` handling skips `atexit`. Install a handler. `SIGINT` raises `KeyboardInterrupt`, after which `atexit` runs. | Default handling exits immediately. Install a handler. |
| `SIGKILL`, OOM kill, `os._exit()` | Queued spans are lost. | Queued spans are lost. |

The SDK installs no signal handlers of its own, because your application may already have them. Add the shutdown call to yours:

<!-- check: import -->
```python
import signal
import sys

from cloudbyte_tracer import init

tracer = init()


def on_sigterm(signum, frame):
    tracer.shutdown()
    sys.exit(0)


signal.signal(signal.SIGTERM, on_sigterm)
```

<!-- check: compile -->
```js
import { init } from 'cloudbyte-tracer';

const tracer = init();

process.once('SIGTERM', async () => {
  await tracer.shutdown();
  process.exit(0);
});
```

Web frameworks usually offer a shutdown hook instead; see [Web servers](integrations/web-servers.md).

## Serverless functions

In AWS Lambda, Google Cloud Functions, Azure Functions and similar platforms, the runtime may freeze the process as soon as your handler returns, and the background sender freezes with it. **Flush before returning**, inside the handler:

```python
from cloudbyte_tracer import init

tracer = init()  # once per cold start, outside the handler


def handler(event, context):
    try:
        with tracer.span("lambda_invocation", kind="agent", input=event) as run:
            result = {"ok": True}
            run.set_output(result)
            return result
    finally:
        tracer.flush(timeout=3)


print(handler({"question": "hi"}, None))
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init(); // once per cold start, outside the handler

export const handler = async (event) => {
  try {
    return await tracer.withSpan('lambda_invocation', { kind: 'agent', input: event }, async (run) => {
      const result = { ok: true };
      run.setOutput(result);
      return result;
    });
  } finally {
    await tracer.flush(3000);
  }
};

console.log(await handler({ question: 'hi' }));
```

Keep the flush timeout well inside your function's own timeout. A complete Lambda guide is in [Serverless and jobs](integrations/serverless-and-jobs.md).

## Batch jobs

A job that creates many spans and then exits needs time to send them. The 5-second defaults suit interactive agents; give a batch job more:

```python
from cloudbyte_tracer import init

tracer = init()

for i in range(3):
    with tracer.span(f"process_item_{i}", kind="agent"):
        pass

tracer.flush(timeout=60)
tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init();

for (let i = 0; i < 3; i++) {
  await tracer.withSpan(`process_item_${i}`, { kind: 'agent' }, async () => {});
}

if (!(await tracer.flush(60_000))) {
  console.error('cloudbyte: not all spans were sent before the deadline');
}
await tracer.shutdown();
```

How long sending takes depends on the server and the network; allow roughly a second per few hundred spans. If a job produces more than 120 batches a minute, the server's rate limit slows it down; a larger `flush_interval` / `flushInterval` makes fewer, larger batches.

## Forked processes and workers

The Python sender is a thread, and threads do not survive `os.fork()`. In a forked child, create the tracer after the fork:

- **Gunicorn**: call `init()` in the `post_fork` server hook. Without `--preload`, initialising at import time in your app module also works, because each worker imports the app after forking.
- **Celery** (prefork pool): call `init()` from the `worker_process_init` signal.
- **multiprocessing** with the `fork` start method: call `init()` at the start of the child's target function.

Examples are in [Serverless and jobs](integrations/serverless-and-jobs.md#queue-workers). In Node, each `worker_threads` worker and each child process loads its own copy of the SDK and needs its own `init()`.

## Authentication failures

A `401` (unknown or malformed key) or `403` (agent disabled, or Agent Observability not enabled for the organisation) stops the tracer that received it:

1. It drops everything queued and every later span.
2. It prints `cloudbyte_tracer: HTTP 401: access denied; not sending further spans` once.
3. A [runtime guard](runtime-guard.md) attached to the tracer stops refreshing its policy.

Re-enabling the agent or the organisation setting does not restart a stopped tracer. Fix the cause, then restart the process (or call `init()` again).

## Delivery guarantees

Delivery is **best effort**:

- The queue is in memory only. There is no disk spool, so spans queued when a process is killed are lost.
- The queue is bounded (10,000 copies or 8 MB). When the server is unreachable for a long time, the oldest copies are dropped first, with one warning: `queue full; dropping oldest spans to keep tracing memory bounded`.
- There is no sampling: every span you create is queued.
- A single copy too large for one request (about 4 MB after content limits) is dropped with a warning.

If you need an audit trail that must not lose records, keep it in your own system as well.
