# Python API reference

Package `cloudbyte-tracer`, module `cloudbyte_tracer`. Version 0.3.0. Every name below is exported from the top-level module (`from cloudbyte_tracer import ...`). Anything not listed here, including modules and attributes whose names start with `_`, is internal and may change without notice.

Tracing functions never raise into your code because of the SDK: internal failures are reported on stderr with the prefix `cloudbyte_tracer:`. Exceptions raised by **your** code inside spans propagate unchanged. The runtime guard is the deliberate exception: it raises `RuntimeGuardError` to stop a call.

| Name | Kind | Since |
| --- | --- | --- |
| [`init`](#init) | function | 0.1.0 |
| [`get_tracer`](#get_tracer) | function | 0.1.0 |
| [`trace`](#trace) | decorator | 0.1.0 |
| [`flush`](#flush) | function | 0.1.0 |
| [`shutdown`](#shutdown) | function | 0.1.0 |
| [`bind_context`](#bind_context) | function | 0.1.0 |
| [`Tracer`](#tracer) | class | 0.1.0 |
| [`Span`](#span) | class | 0.1.0 |
| [`RuntimeGuard`](#runtimeguard) | class | 0.3.0 |
| [`RuntimeGuardError`](#runtimeguarderror) | exception | 0.3.0 |
| [`Evidence`](#evidence) | dataclass | 0.3.0 |
| [`GuardResult`](#guardresult) | dataclass | 0.3.0 |
| [`security_run_attributes`](#security_run_attributes) | function | 0.3.0 |
| [`security_tool_attributes`](#security_tool_attributes) | function | 0.3.0 |
| [`__version__`](#__version__) | str | 0.1.0 |

(`RuntimeGuard` and its types first appeared in 0.2.0, which was not published.)

## Module functions

### `init`

```text
init(api_key=None, base_url=None, **options) -> Tracer
```

Creates a [`Tracer`](#tracer), makes it the process default (used by [`trace`](#trace), [`flush`](#flush), [`shutdown`](#shutdown) and [`get_tracer`](#get_tracer)) and returns it. If a default tracer already exists, it is shut down first.

| Parameter | Description |
| --- | --- |
| `api_key` | Agent key. Default: `CLOUDBYTE_AGENT_KEY`. |
| `base_url` | Server origin. Default: `CLOUDBYTE_BASE_URL`, else `https://api.cloudbyte.ai`. |
| `**options` | Any keyword argument of [`Tracer`](#tracer). |

```python
from cloudbyte_tracer import init

tracer = init(service_name="my-agent")
tracer.shutdown()
```

### `get_tracer`

```text
get_tracer() -> Tracer
```

Returns the default tracer. If `init()` has not been called, creates one from the environment (as `Tracer()`) and makes it the default.

```python
import cloudbyte_tracer

cloudbyte_tracer.init()
tracer = cloudbyte_tracer.get_tracer()
with tracer.span("step"):
    pass
cloudbyte_tracer.shutdown()
```

### `trace`

```text
trace(fn=None, *, name=None, kind="custom")
```

Decorator that runs each call of a function inside a span of the **default** tracer, looked up at call time (so it may decorate functions before `init()` runs). Works on regular and `async def` functions. Use as `@trace` or `@trace(name=..., kind=...)`.

| Parameter | Default | Description |
| --- | --- | --- |
| `fn` | `None` | The function, when used without parentheses. |
| `name` | the function's `__name__` | Span name. |
| `kind` | `"custom"` | Span kind. |

Arguments and return values are not recorded. Generators are not supported as such: the span covers only the creation of the generator object.

```python
from cloudbyte_tracer import init, trace


@trace(kind="tool")
def add(a: int, b: int) -> int:
    return a + b


tracer = init()
with tracer.span("calc", kind="agent"):
    print(add(2, 3))
tracer.shutdown()
```

### `flush`

```text
flush(timeout=5.0) -> None
```

Calls [`Tracer.flush`](#tracerflush) on the default tracer (creating one from the environment if there is none).

```python
import cloudbyte_tracer

cloudbyte_tracer.init()
cloudbyte_tracer.flush(timeout=2.0)
cloudbyte_tracer.shutdown()
```

### `shutdown`

```text
shutdown() -> None
```

Shuts down the default tracer, if there is one. Does nothing otherwise.

### `bind_context`

```text
bind_context(fn) -> Callable
```

Captures the current `contextvars` context (including the active span) and returns a function that runs `fn` in a fresh copy of it on every call, with the same arguments and return value. Use it to carry the active span into threads, which do not inherit context. See [Manual tracing](../manual-tracing.md#threads-in-python).

```python
import threading

from cloudbyte_tracer import bind_context, init

tracer = init()


def work() -> None:
    with tracer.span("in_thread"):
        pass


with tracer.span("parent", kind="agent"):
    thread = threading.Thread(target=bind_context(work))
    thread.start()
    thread.join()

tracer.shutdown()
```

## `Tracer`

```text
class Tracer(api_key=None, base_url=None, *, capture_content=None, redact=None,
             service_name=None, auto_capture=None, debug=False, tracer_provider=None,
             flush_interval=1.0, max_batch=100, timeout=5.0, retry_delays=(0.5, 1.0, 2.0))
```

Creates spans and sends them to CloudByte from a background thread. Constructing a `Tracer` starts its sender thread and registers its `shutdown` with `atexit`. Creating one directly does **not** make it the default tracer; use [`init`](#init) for that.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `api_key` | `str \| None` | `CLOUDBYTE_AGENT_KEY` | Agent key; whitespace is stripped. Missing or blank disables tracing. |
| `base_url` | `str \| None` | `CLOUDBYTE_BASE_URL`, else `https://api.cloudbyte.ai` | Server origin (`http`/`https`, no credentials, query or fragment). Invalid disables tracing. |
| `capture_content` | `bool \| None` | `CLOUDBYTE_CAPTURE_CONTENT`, else `True` | Send inputs and outputs. |
| `redact` | `Callable[[object, str, dict], object] \| None` | `None` | Content hook `(value, field, span) -> value`. See [Privacy and redaction](../privacy-and-redaction.md#redact-content-before-it-is-sent). |
| `service_name` | `str \| None` | `None` | Adds attribute `service.name` to every span. |
| `auto_capture` | `bool \| list[str] \| None` | `None` | `True`, or a list of `"openai"`, `"anthropic"`, `"langchain"`. Needs the matching extras. |
| `debug` | `bool` | `False` | Print the index and reason of each span the server rejects (a one-line summary per batch is printed either way). |
| `tracer_provider` | `opentelemetry.sdk.trace.TracerProvider \| None` | `None` | Attach to an existing provider. Needs `opentelemetry-sdk`. |
| `flush_interval` | `float` | `1.0` | Seconds the sender holds a batch open. |
| `max_batch` | `int` | `100` | Copies per batch, 1 to 500. |
| `timeout` | `float` | `5.0` | Seconds per HTTP attempt. |
| `retry_delays` | iterable of `float` | `(0.5, 1.0, 2.0)` | Seconds to wait before each retry. |

An unknown keyword argument disables the tracer (see [Configuration](../configuration.md#python-options)). `CLOUDBYTE_DISABLED` disables it regardless of arguments.

```python
from cloudbyte_tracer import Tracer

tracer = Tracer(service_name="worker", flush_interval=0.5)
with tracer.span("job", kind="agent"):
    pass
tracer.shutdown()
```

### `Tracer.span`

```text
span(name, kind="custom", *, input=None, model=None, attributes=None, parent=None) -> Span
```

Returns a new [`Span`](#span), to be used as a context manager. Its parent is `parent` if that is a `Span`, otherwise the span active in the current context; without either, the span is a root and starts a new run.

| Parameter | Type | Description |
| --- | --- | --- |
| `name` | `str` | Span name, cut to 200 characters. Non-strings are converted with `str()`; an empty name becomes `span`. |
| `kind` | `str` | `"agent"`, `"llm"`, `"tool"`, `"retrieval"` or `"custom"`. Others become `"custom"` with a warning. |
| `input` | any | Input content. Dropped when content capture is off. |
| `model` | `str \| None` | Model name, cut to 200 characters. |
| `attributes` | mapping `\| None` | Initial attributes. Values other than `str`, `bool`, `int` and finite `float` are converted with `str()`. |
| `parent` | `Span \| None` | Explicit parent. Other values are ignored. |

```python
from cloudbyte_tracer import init

tracer = init()
with tracer.span("lookup", kind="tool", input={"id": 7}, attributes={"source": "crm"}) as span:
    span.set_output({"name": "Ada"})
tracer.shutdown()
```

### `Tracer.trace`

```text
trace(fn=None, *, name=None, kind="custom")
```

Like the module-level [`trace`](#trace), but bound to this tracer.

```python
import asyncio

from cloudbyte_tracer import Tracer

tracer = Tracer()


@tracer.trace(kind="tool")
async def fetch(url: str) -> str:
    return "ok"


print(asyncio.run(fetch("https://example.com")))
tracer.shutdown()
```

### `Tracer.flush`

```text
flush(timeout=5.0) -> None
```

Blocks until every span copy queued before the call has been sent or dropped, or `timeout` seconds pass. On timeout prints `flush timed out with N span(s) still unsent`. Returns immediately when nothing is pending or the tracer is stopped.

### `Tracer.shutdown`

```text
shutdown() -> None
```

Flushes (up to 5 seconds), stops the sender thread (waiting up to 2 seconds for it to finish), removes auto-capture instrumentation and shuts down the SDK's private OpenTelemetry provider. Idempotent. Runs automatically at interpreter exit. Spans created afterwards are not sent.

## `Span`

One timed step of a run. Create spans with [`Tracer.span`](#tracerspan); do not instantiate `Span` yourself.

As a context manager, entering starts the span (and, for a root span, queues its start copy) and makes it the active span in the current context; exiting ends it and queues its end copy. If an exception escapes the block, the span gets status `error` with the exception's class name and message, and the exception is re-raised unchanged.

| Attribute | Type | Description |
| --- | --- | --- |
| `trace_id` | `str` | 32 hex characters; shared by every span of the run. |
| `span_id` | `str` | 16 hex characters. |
| `parent_span_id` | `str \| None` | `None` for a root span. |

With auto-capture or `tracer_provider`, the IDs are replaced by OpenTelemetry IDs when the span is entered.

All methods return `None`, never raise, and may be called any number of times before the span ends.

| Method | Description |
| --- | --- |
| `set_output(value)` | Sets the output. Ignored when content capture is off. |
| `set_usage(*, input_tokens=None, output_tokens=None, cache_read_tokens=None, cache_write_tokens=None)` | Sets token counts. `None` leaves a count unchanged. Each value must be a non-negative `int` (not `bool`); others are ignored with a warning. Values are clamped to 2,147,483,647. |
| `set_attribute(key, value)` | Sets one attribute. `key` is converted with `str()`; `value` as in `Tracer.span`'s `attributes`. |
| `set_status(status, *, error_type=None, error_message=None)` | `status` is `"ok"`, `"error"` or `"unset"`; anything else is ignored with a warning. With `"error"`, `error_type` and/or `error_message` set the error (type defaults to `"Error"`, message to `""`). Any other status clears the error. |
| `record_error(exc)` | Sets status `"error"` and the error to `type(exc).__name__` and `str(exc)`. Does not raise. |

There is no `set_model`; pass `model=` to `Tracer.span`.

```python
from cloudbyte_tracer import init

tracer = init()
with tracer.span("call_model", kind="llm", model="gpt-4o-mini") as span:
    span.set_output("hi")
    span.set_usage(input_tokens=3, output_tokens=1)
    span.set_attribute("temperature", 0.0)
    span.set_status("ok")
    print(span.trace_id, span.span_id, span.parent_span_id)
tracer.shutdown()
```

## `RuntimeGuard`

> Requires 0.3.0. Guide: [Runtime guard](../runtime-guard.md).

```text
class RuntimeGuard(tracer, *, enforce=False, approve=None, timeout=30, system_prompt=None,
                   approved_destinations=None)
```

Checks wrapped model and tool calls against the agent's runtime policy. Starts a daemon thread (`cloudbyte-runtime-guard`) that loads the policy immediately and refreshes it about every 20 seconds.

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `tracer` | `Tracer` | required | The tracer whose key, base URL and spans the guard uses. |
| `enforce` | `bool` | `False` | Opt in to enforcement. Only `True` enables it. Effective only when the policy mode is also `enforce`. |
| `approve` | callable `\| None` | `None` | `approve(request: dict) -> bool`, sync or `async`. Called for held calls in `run_async`. A sync callable runs in a worker thread. Must return exactly `True` to approve. |
| `timeout` | `float` | `30` | Seconds to wait for `approve`; clamped to 0.001 to 30. |
| `system_prompt` | `str \| None` | `None` | Kept in memory (first 8,192 characters) to detect system-prompt leaks in model output. Never sent. |
| `approved_destinations` | iterable of `str` \| `str` \| `None` | `None` | Hostname allowlist. See [Destination allowlist](../agent-security.md#destination-allowlist). |

### `RuntimeGuard.refresh`

```text
refresh() -> bool
```

Fetches the policy now (HTTP timeout 2 seconds) and returns `True` if a valid policy was loaded. Returns `False` without a request when the guard is closed, the tracer is disabled, the base URL is neither `https` nor `http` on a loopback host, or a previous failure's back-off has not elapsed.

### `RuntimeGuard.close`

```text
close() -> None
```

Stops background refresh and drops the cached policy.

### `RuntimeGuard.source`

```text
source(name, source, content=None, *, parents=()) -> Evidence
```

Records a `retrieval` span named `name` with `content` as its output and returns [`Evidence`](#evidence) for it.

| Parameter | Description |
| --- | --- |
| `source` | One of `"user"`, `"system"`, `"local"` (trusted); `"web"`, `"email"`, `"document"`, `"retrieval"`, `"external_tool"` (untrusted); `"model"`, `"tool"`, `"unknown"`. Other values become `"unknown"`. |
| `content` | The content. Scanned for injection signals when untrusted. |
| `parents` | Evidence this content was derived from. |

### `RuntimeGuard.run`

```text
run(name, action, payload, invoke, *, source=None, parents=(), destination=None) -> GuardResult
```

Checks and, if allowed, performs a call synchronously. Opens a span named `name` (kind `llm` for action `"model"`, else `tool`) with `payload` as input, records the decision, then calls `invoke(payload_to_send)` and returns `GuardResult(value, evidence)`. A call that needs approval raises `RuntimeGuardError("approval_required")`.

| Parameter | Description |
| --- | --- |
| `action` | `"model"`, `"egress"`, `"credential_read"`, `"configuration_write"` or `"destructive_tool"`. |
| `payload` | JSON data describing the call. Under enforcement, `invoke` receives a validated copy. |
| `invoke` | `invoke(payload) -> value`. Makes the real call. |
| `source` | The call's own source label. Default `"model"` for model calls, `"tool"` otherwise. |
| `parents` | Evidence of the content the call uses. At most 16 count. |
| `destination` | `{"url": ..., "provider": ..., "region": ...}`. See [Destinations](../agent-security.md#destinations). |

### `RuntimeGuard.run_async`

```text
async run_async(name, action, payload, invoke, *, source=None, parents=(), destination=None) -> GuardResult
```

As `run`, but `invoke` may return an awaitable, and held calls go to `approve`. Raises `RuntimeGuardError("approval_denied")` if approval is not granted. Cancelling the awaiting task cancels a pending approval.

```python
import asyncio

from cloudbyte_tracer import RuntimeGuard, init


async def main() -> None:
    tracer = init()
    guard = RuntimeGuard(tracer)
    with tracer.span("turn", kind="agent"):
        question = guard.source("question", "user", "What's the weather in Paris?")
        result = await guard.run_async(
            "weather_api",
            "egress",
            {"city": "Paris"},
            lambda payload: asyncio.sleep(0, result={"temp_c": 18}),
            parents=[question],
        )
        print(result.value, result.evidence.span_id)
    guard.close()
    tracer.shutdown()


asyncio.run(main())
```

## `RuntimeGuardError`

```text
class RuntimeGuardError(RuntimeError):
    code: str
```

Raised by guard wrappers to stop a call. `str(err)` is `"Runtime guard: <code>"`. Codes: `blocked`, `approval_required`, `approval_denied`, `policy_unavailable`, `input_unavailable`, `invalid_action`. See [Errors](../runtime-guard.md#errors).

## `Evidence`

```text
@dataclass(frozen=True)
class Evidence:
    span_id: str
    trace_id: str
```

A reference to a source or a guarded call, with its trust level (kept privately). Returned by `RuntimeGuard.source` and in `GuardResult.evidence`; pass it in `parents`. Only evidence issued by the same guard is honoured.

## `GuardResult`

```text
@dataclass(frozen=True)
class GuardResult:
    value: object
    evidence: Evidence
```

What `run` and `run_async` return: the value returned by `invoke`, and evidence for the call's result.

## `security_run_attributes`

> Requires 0.3.0. Guide: [Run attributes](../agent-security.md#run-attributes).

```text
security_run_attributes(*, secret=None, end_user_id=None, session_id=None, system_prompt=None,
                        model=None, tools=None, frameworks=False) -> dict[str, str]
```

Returns `{"cloudbyte.security.v1": json_text}` for the root `agent` span's attributes. Never raises.

| Parameter | Description |
| --- | --- |
| `secret` | HMAC key, a `str` of at least 32 UTF-8 bytes. Without it the three fingerprints are omitted (one warning per process). |
| `end_user_id`, `session_id`, `system_prompt` | Sent as HMAC-SHA256 hex fingerprints. Values over 256 KiB are omitted. |
| `model` | Model name, sent as is if it matches `[A-Za-z0-9][A-Za-z0-9_.:/-]{0,95}`. |
| `tools` | `list` or `tuple` of up to 64 tool names (same pattern); sent sorted and de-duplicated, or omitted entirely if any is invalid. |
| `frameworks` | `True` to include installed versions of `openai`, `anthropic`, `langchain`, `langchain-core`, `langgraph`, `google-genai`, `boto3`. |

```python
from cloudbyte_tracer import security_run_attributes

attrs = security_run_attributes(secret="x" * 32, end_user_id="user-1", model="gpt-4o-mini", tools=["search"])
print(attrs)
```

## `security_tool_attributes`

> Requires 0.3.0. Guide: [Tool attributes](../agent-security.md#tool-attributes).

```text
security_tool_attributes(*, destination=None, dispatched=True, denied=False) -> dict[str, str]
```

Returns `{"cloudbyte.security.v1": json_text}` for a `tool` or `llm` span.

| Parameter | Description |
| --- | --- |
| `destination` | `{"url": str, "provider": str, "region": str}`, any subset. Only the URL's DNS host is sent. |
| `dispatched` | `True`: the request was sent. `False`: only attempted. |
| `denied` | `True`: the call was refused for lack of permission. |

```python
from cloudbyte_tracer import security_tool_attributes

print(security_tool_attributes(destination={"url": "https://api.example.com/v1/items?id=1", "provider": "example"}))
# {'cloudbyte.security.v1': '{"destination":{"state":"dispatched","host":"api.example.com","provider":"example"}}'}
```

## `__version__`

```text
__version__: str
```

The installed package version, for example `"0.3.0"`; `"0+unknown"` when imported from a source tree that was never installed.

## Environment variables

`CLOUDBYTE_AGENT_KEY`, `CLOUDBYTE_BASE_URL`, `CLOUDBYTE_CAPTURE_CONTENT`, `CLOUDBYTE_DISABLED`. See [Configuration](../configuration.md#environment-variables).
