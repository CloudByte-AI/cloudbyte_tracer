# Manual tracing

Manual tracing records your own code as spans. It needs no optional dependencies and works alongside [auto-capture](auto-capture.md): spans you open become parents of the model calls that auto-capture records inside them.

- [Open a span](#open-a-span)
- [Nest spans](#nest-spans)
- [Decorate functions](#decorate-functions)
- [Record output, model, usage and attributes](#record-output-model-usage-and-attributes)
- [Status and errors](#status-and-errors)
- [Propagate context](#propagate-context) across async code, threads and workers
- [Span IDs](#span-ids)

## Open a span

### Python

`tracer.span()` returns a `Span` that you use as a context manager. The span starts when the `with` block is entered and ends when it exits.

```python
from cloudbyte_tracer import init

tracer = init()

with tracer.span("handle_request", kind="agent", input={"user": "u_123", "text": "hi"}) as span:
    span.set_output("hello")

tracer.shutdown()
```

Signature: `tracer.span(name, kind="custom", *, input=None, model=None, attributes=None, parent=None)`. Always use the returned span in a `with` statement; a span that is never entered is never sent.

### Node.js

`tracer.withSpan()` runs a callback inside a new span and returns whatever the callback returns. If the callback returns a promise, the span ends when the promise settles and `withSpan` returns that promise.

```js
import { init } from 'cloudbyte-tracer';

const tracer = init();

const result = await tracer.withSpan(
  'handle_request',
  { kind: 'agent', input: { user: 'u_123', text: 'hi' } },
  async (span) => {
    span.setOutput('hello');
    return 'hello';
  },
);
console.log(result);

await tracer.shutdown();
```

Signature: `tracer.withSpan(name, options, fn)`. `options` is required; pass `{}` for a `custom` span with no other fields. Synchronous callbacks work too: the span ends when the callback returns.

### Span options

| Python | Node | Default | Meaning |
| --- | --- | --- | --- |
| `name` | `name` | required | Step name shown in CloudByte. Cut to 200 characters; an empty name becomes `span`. |
| `kind` | `kind` | `"custom"` | `agent`, `llm`, `tool`, `retrieval` or `custom`. See [Concepts](concepts.md#span-kinds). |
| `input` | `input` | none | Any JSON-serialisable value. Omitted when content capture is off. |
| `model` | `model` | none | Model name, cut to 200 characters. |
| `attributes` | `attributes` | none | Flat map of string keys to strings, numbers or booleans. |
| `parent` | `parent` | current span | Explicit parent span. See [Propagate context](#propagate-context). |

The module-level `withSpan()` in Node uses the tracer created by `init()`, so you do not have to pass the tracer around:

```js
import { init, shutdown, withSpan } from 'cloudbyte-tracer';

init();
withSpan('startup_check', { kind: 'custom' }, (span) => span.setAttribute('ok', true));
await shutdown();
```

## Nest spans

A span opened while another span is active becomes its child. The SDK tracks the active span with `contextvars` in Python and `AsyncLocalStorage` in Node, so nesting follows your code's structure, including across `await`.

```python
from cloudbyte_tracer import init

tracer = init()

with tracer.span("research", kind="agent") as run:
    with tracer.span("web_search", kind="retrieval") as search:
        search.set_output(["result 1", "result 2"])
    with tracer.span("summarise", kind="llm", model="gpt-4o-mini") as llm:
        llm.set_output("summary")
        with tracer.span("count_tokens") as count:  # child of "summarise"
            count.set_attribute("tokens", 128)
    run.set_output("summary")

tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init();

await tracer.withSpan('research', { kind: 'agent' }, async (run) => {
  await tracer.withSpan('web_search', { kind: 'retrieval' }, async (search) => {
    search.setOutput(['result 1', 'result 2']);
  });
  await tracer.withSpan('summarise', { kind: 'llm', model: 'gpt-4o-mini' }, async (llm) => {
    llm.setOutput('summary');
    tracer.withSpan('count_tokens', {}, (count) => count.setAttribute('tokens', 128));
  });
  run.setOutput('summary');
});

await tracer.shutdown();
```

Each root span starts a new run. Opening two root spans one after the other produces two runs.

## Decorate functions

Decorators and wrappers record a function call as a span, with its timing and any error. They do not record arguments or return values; open a span with `tracer.span()` / `withSpan()` when you need content.

### Python

`@trace` (module level) and `@tracer.trace` work on regular and `async` functions, with or without arguments. The span name defaults to the function's `__name__`.

```python
import asyncio

from cloudbyte_tracer import init, trace


@trace(kind="tool")
def lookup_order(order_id: str) -> dict:
    return {"id": order_id, "status": "shipped"}


@trace(name="fetch_weather", kind="tool")
async def weather(city: str) -> str:
    await asyncio.sleep(0)
    return "sunny"


@trace
def helper() -> None:  # bare decorator: kind "custom", name "helper"
    pass


tracer = init()
with tracer.span("assistant_turn", kind="agent"):
    lookup_order("A-1001")
    asyncio.run(weather("Paris"))
    helper()
tracer.shutdown()
```

The module-level `@trace` resolves the default tracer each time the function is called, so you can decorate functions before calling `init()`. `@tracer.trace` is bound to that tracer instance.

Decorators wrap the call itself. A decorated generator or async generator gets a span that ends as soon as the generator object is created, not when it is exhausted; open a span inside the generator instead.

### Node.js

`trace(fn, options)` (module level) and `tracer.trace(fn, options)` return a function with the same signature that runs `fn` inside a span. The wrapper keeps `this`, the arguments and the return value, including promises. The span name defaults to `fn.name`.

```js
import { init, trace } from 'cloudbyte-tracer';

const lookupOrder = trace(
  async (orderId) => ({ id: orderId, status: 'shipped' }),
  { name: 'lookup_order', kind: 'tool' },
);

const tracer = init();
const weather = tracer.trace(async function fetchWeather(city) {
  return `sunny in ${city}`;
}, { kind: 'tool' });

await tracer.withSpan('assistant_turn', { kind: 'agent' }, async () => {
  await lookupOrder('A-1001');
  await weather('Paris');
});

await tracer.shutdown();
```

`options` accepts every [span option](#span-options) plus `name`. An `input` given here is recorded on every call.

## Record output, model, usage and attributes

| Python | Node | Effect |
| --- | --- | --- |
| `span.set_output(value)` | `span.setOutput(value)` | Sets the output. Ignored when content capture is off. |
| `model=` when opening the span | `span.setModel(name)` or `model` option | Sets the model name. Python has no `set_model()`; pass `model=` to `tracer.span()`. |
| `span.set_usage(input_tokens=, output_tokens=, cache_read_tokens=, cache_write_tokens=)` | `span.setUsage({ input_tokens, output_tokens, cache_read_tokens, cache_write_tokens })` | Sets token counts. Later calls update only the keys they pass. |
| `span.set_attribute(key, value)` | `span.setAttribute(key, value)` | Sets one attribute. |

```python
from cloudbyte_tracer import init

tracer = init()

with tracer.span("chat", kind="llm", model="claude-sonnet-4-5", input=[{"role": "user", "content": "hi"}]) as llm:
    llm.set_output({"role": "assistant", "content": "hello"})
    llm.set_usage(input_tokens=12, output_tokens=3, cache_read_tokens=0)
    llm.set_attribute("temperature", 0.2)
    llm.set_attribute("customer_tier", "gold")

tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init();

tracer.withSpan('chat', { kind: 'llm', input: [{ role: 'user', content: 'hi' }] }, (llm) => {
  llm.setModel('claude-sonnet-4-5');
  llm.setOutput({ role: 'assistant', content: 'hello' });
  llm.setUsage({ input_tokens: 12, output_tokens: 3, cache_read_tokens: 0 });
  llm.setAttribute('temperature', 0.2);
  llm.setAttribute('customer_tier', 'gold');
});

await tracer.shutdown();
```

### Token usage rules

- Keys are snake_case in both languages: `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`.
- Values must be non-negative integers. Python ignores an invalid value immediately and prints a warning; Node accepts it on the span and leaves it out when sending. Booleans are not counts.
- Values above 2,147,483,647 are clamped to that number.
- Report cache reads and writes separately from `input_tokens`, the way your provider reports them.

### Attribute rules

- Values must be strings, numbers or booleans. Python converts anything else with `str(value)`. Node's `setAttribute` converts arrays, `null` and objects with their own string form (such as `Date`) with `String(value)`, and drops a plain object with a warning (`ignoring attribute 'key' on span 'name': objects cannot be stored ...`) instead of storing `[object Object]`, as 0.3.0 and earlier did. Serialise structured values yourself, for example with `json.dumps` or `JSON.stringify`.
- Non-finite numbers (`NaN`, `Infinity`) are dropped when sending.
- All attributes of one span together must fit in 32 KB of JSON. If they do not, the SDK drops the largest attributes first until they fit.
- String attribute values pass through your [redaction hook](privacy-and-redaction.md#redact-content-before-it-is-sent) as field `attributes.<key>`.
- Some attribute names are reserved: `service.name`, `cloudbyte.injection.v1` and `cloudbyte.security.v1`. See [Span attributes](reference/span-attributes.md).

## Status and errors

A span's status is `ok`, `error` or `unset`.

| What happens | Resulting status and error |
| --- | --- |
| The block or callback finishes normally | `ok`, unless you set another status |
| An exception escapes the block or callback | `error`, with `error.type` = the exception's class name and `error.message` = its message. The exception propagates to your code unchanged. |
| You call `record_error(exc)` / `recordError(err)` | `error`, with the type and message of that exception. Nothing is raised. |
| You call `set_status(status)` / `setStatus(status)` | That status. Any other value is ignored. |

Use `record_error` for failures you handle yourself:

```python
from cloudbyte_tracer import init

tracer = init()

with tracer.span("send_email", kind="tool") as span:
    try:
        raise TimeoutError("SMTP server did not answer")
    except TimeoutError as exc:
        span.record_error(exc)  # marked as failed, execution continues
        span.set_output({"queued_for_retry": True})

tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init();

await tracer.withSpan('send_email', { kind: 'tool' }, async (span) => {
  try {
    throw new Error('SMTP server did not answer');
  } catch (err) {
    span.recordError(err); // marked as failed, execution continues
    span.setOutput({ queued_for_retry: true });
  }
});

await tracer.shutdown();
```

In Python, `set_status` also takes the error details directly, which is useful when the failure is not an exception:

```python
from cloudbyte_tracer import init

tracer = init()

with tracer.span("validate_answer", kind="custom") as span:
    span.set_status("error", error_type="ValidationError", error_message="answer cites no source")

tracer.shutdown()
```

In Python, setting any status other than `error` clears a previously recorded error. In Node, `setStatus` takes only the status and leaves a recorded error in place; use `recordError` to attach a type and message. A thrown value that is not an `Error` is recorded with type `Error` and its string form as the message.

Error messages are cut to 4,096 characters. Error text is not passed through the redaction hook, so keep secrets out of exception messages.

## Propagate context

The parent of a new span is the span that is active where it is created.

| Situation | Python | Node |
| --- | --- | --- |
| Nested calls and `await` | Automatic | Automatic |
| Concurrent tasks (`asyncio.gather`, `Promise.all`) | Automatic. Each task keeps its own parent. | Automatic. Each promise keeps its own parent. |
| `asyncio.to_thread` | Automatic | n/a |
| Threads (`threading.Thread`, `ThreadPoolExecutor`) | Use `bind_context(fn)` or `parent=` | n/a |
| `worker_threads`, child processes, queues, other services | Pass `parent=` in-process; otherwise start a new run | Pass the `parent` option in-process; otherwise start a new run |

### Concurrent branches

```python
import asyncio

from cloudbyte_tracer import init

tracer = init()


async def fetch(source: str) -> str:
    with tracer.span(f"fetch_{source}", kind="retrieval") as span:
        await asyncio.sleep(0.01)
        span.set_output(f"data from {source}")
        return source


async def main() -> None:
    with tracer.span("gather_context", kind="agent"):
        await asyncio.gather(fetch("wiki"), fetch("crm"), fetch("tickets"))


asyncio.run(main())
tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init();
const fetchSource = (source) =>
  tracer.withSpan(`fetch_${source}`, { kind: 'retrieval' }, async (span) => {
    span.setOutput(`data from ${source}`);
    return source;
  });

await tracer.withSpan('gather_context', { kind: 'agent' }, () =>
  Promise.all(['wiki', 'crm', 'tickets'].map(fetchSource)),
);

await tracer.shutdown();
```

### Threads in Python

Threads do not inherit Python's context. Wrap the function you submit with `bind_context`, which snapshots the current context when you call it and runs the function in a copy of that snapshot on each call:

```python
from concurrent.futures import ThreadPoolExecutor

from cloudbyte_tracer import bind_context, init

tracer = init()


def score(doc: str) -> int:
    with tracer.span("score_document", kind="custom") as span:
        span.set_attribute("doc", doc)
        return len(doc)


with tracer.span("rank", kind="agent"):
    work = bind_context(score)  # captures "rank" as the active span
    with ThreadPoolExecutor(max_workers=4) as pool:
        print(list(pool.map(work, ["a", "bb", "ccc"])))

tracer.shutdown()
```

Alternatively, pass the parent explicitly:

```python
import threading

from cloudbyte_tracer import init

tracer = init()

with tracer.span("rank", kind="agent") as run:
    def worker() -> None:
        with tracer.span("score_document", parent=run):
            pass

    thread = threading.Thread(target=worker)
    thread.start()
    thread.join()

tracer.shutdown()
```

The parent must still be open when the child starts, and a child should finish before its parent.

### Explicit parents in Node

`AsyncLocalStorage` follows promises, timers and event-emitter callbacks within one thread. For code that loses the context, such as callbacks invoked from a native library's own pool, pass the parent span:

```js
import { init } from 'cloudbyte-tracer';

const tracer = init();

await tracer.withSpan('rank', { kind: 'agent' }, async (run) => {
  const later = () => tracer.withSpan('score_document', { parent: run }, () => 42);
  await new Promise((resolve) => setImmediate(() => resolve(later())));
});

await tracer.shutdown();
```

A `parent` that belongs to a different `Tracer` instance is ignored in Node, and the span starts a new run.

### Across processes

A span cannot be continued in another process. Work handed to a queue, a `worker_threads` worker, a subprocess or another service should open its own root span (and so its own run), with an attribute such as `parent_trace_id` that links back if you need it.

## Span IDs

Every span has a 32-character hex trace ID and a 16-character hex span ID.

| Python | Node |
| --- | --- |
| `span.trace_id` | `span.traceId` |
| `span.span_id` | `span.spanId` |
| `span.parent_span_id` (`None` for a root) | `span.parentSpanId` (`null` for a root) |

```python
from cloudbyte_tracer import init

tracer = init()

with tracer.span("handle_request", kind="agent") as span:
    print("trace", span.trace_id, "span", span.span_id)

tracer.shutdown()
```

When auto-capture is on, IDs come from OpenTelemetry and are assigned when the span starts. In Python, read them inside the `with` block, not from the object returned by `tracer.span()` before entering it.

The trace ID is a useful correlation key: log it with your application logs, or return it in a response header, to find the run in CloudByte later.

## See also

- [Python API reference](reference/python-api.md#span) and [Node API reference](reference/node-api.md#span) for every method.
- [Auto-capture](auto-capture.md) to record model and framework calls automatically.
- [Delivery and shutdown](delivery-and-shutdown.md) for when spans are sent.
