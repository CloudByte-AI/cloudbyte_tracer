# Configuration

You configure a tracer once, when you create it with `init()` (or `Tracer(...)` / `new Tracer(...)`). Options passed in code take precedence over environment variables, which take precedence over the defaults. Environment variables are read when the tracer is created, not when the package is imported.

- [Environment variables](#environment-variables)
- [Python options](#python-options)
- [Node.js options](#nodejs-options)
- [Invalid configuration](#invalid-configuration)
- [Recommended settings](#recommended-settings)
- [Limits](#limits)

## Environment variables

| Variable | Default | Read as |
| --- | --- | --- |
| `CLOUDBYTE_AGENT_KEY` | none | The agent key (`cbagt_` + 32 characters). Missing or blank: tracing is disabled and one line is printed to stderr. |
| `CLOUDBYTE_BASE_URL` | `https://api.cloudbyte.ai` | The CloudByte server origin. `http` or `https`, with a host and no user name, password, query or fragment. A trailing `/` is removed. Do not include `/v1/agent-spans`. |
| `CLOUDBYTE_CAPTURE_CONTENT` | `true` | `false`, `0`, `no` or `off` (any case) stops inputs and outputs from being sent. Any other value, or unset, leaves capture on. |
| `CLOUDBYTE_DISABLED` | `false` | `true`, `1`, `yes` or `on` (any case) disables tracing, whatever the code passes. |

`CLOUDBYTE_DISABLED` wins over everything else: a tracer created while it is set never sends.

## Python options

`init(api_key=None, base_url=None, **options)` and `Tracer(api_key=None, base_url=None, **options)` accept:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `api_key` | `str \| None` | `CLOUDBYTE_AGENT_KEY` | Agent key. Surrounding whitespace is removed. |
| `base_url` | `str \| None` | `CLOUDBYTE_BASE_URL`, else `https://api.cloudbyte.ai` | Server origin. An empty string also falls back to the environment. |
| `capture_content` | `bool \| None` | `CLOUDBYTE_CAPTURE_CONTENT`, else `True` | Send span inputs and outputs. See [Privacy and redaction](privacy-and-redaction.md). |
| `redact` | `Callable[[value, field, span], object] \| None` | `None` | Content hook run before each input, output and string attribute is queued. See [Redaction](privacy-and-redaction.md#redact-content-before-it-is-sent). |
| `service_name` | `str \| None` | `None` | Adds a `service.name` attribute to every span. With auto-capture it also names the OpenTelemetry resource (default `cloudbyte-agent`). |
| `auto_capture` | `bool \| list[str] \| None` | `None` | `True` for every installed integration, or a list of `"openai"`, `"anthropic"`, `"langchain"`. See [Auto-capture](auto-capture.md). |
| `tracer_provider` | OpenTelemetry `TracerProvider` | `None` | Attach to your own provider instead of the SDK's private one. See [OpenTelemetry](integrations/opentelemetry.md). |
| `debug` | `bool` | `False` | Print one line per span the server rejects, with its batch index and the server's reason (a one-line summary per batch is printed either way). Never prints content or keys. |
| `flush_interval` | `float` (seconds) | `1.0` | How long the sender holds a batch open for more spans before posting it. `0` posts as soon as anything is queued. |
| `max_batch` | `int` | `100` | Post as soon as this many copies are queued, without waiting for `flush_interval`. Clamped to 1 to 500. |
| `timeout` | `float` (seconds) | `5.0` | Timeout of each HTTP attempt. |
| `retry_delays` | iterable of `float` (seconds) | `(0.5, 1.0, 2.0)` | Wait before each retry of a failed batch. The number of entries is the number of retries, so the default makes at most four attempts. |

There is no `disabled` option in Python. To disable tracing in code, pass `api_key=""`; to disable it from outside, set `CLOUDBYTE_DISABLED=true`.

```python
from cloudbyte_tracer import init

tracer = init(
    service_name="billing-agent",
    capture_content=True,
    flush_interval=2.0,
    max_batch=200,
    timeout=10.0,
    retry_delays=(1.0, 2.0, 4.0, 8.0),
)
tracer.shutdown()
```

> **Misspelled options disable tracing.** An unknown keyword argument (for example `flush_intervall=2`) makes the tracer fall back to a disabled no-op, and stderr names it: `cloudbyte_tracer: tracing disabled: unknown option 'flush_intervall' (did you mean 'flush_interval'?)`. Up to 0.3.0 the only sign was `tracing disabled (missing key or disabled configuration)`; if you see that line on 0.3.0 while your key is set, check your option names.

## Node.js options

`init(options)` and `new Tracer(options)` accept a `TracerOptions` object:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `apiKey` | `string` | `CLOUDBYTE_AGENT_KEY` | Agent key. |
| `baseUrl` | `string` | `CLOUDBYTE_BASE_URL`, else `https://api.cloudbyte.ai` | Server origin. Trailing slashes are removed. |
| `captureContent` | `boolean` | `CLOUDBYTE_CAPTURE_CONTENT`, else `true` | Send span inputs and outputs. |
| `disabled` | `boolean` | `false` | Disable tracing for this tracer. |
| `redact` | `(value, field, span) => unknown` | none | Content hook. See [Redaction](privacy-and-redaction.md#redact-content-before-it-is-sent). |
| `serviceName` | `string` | none | Adds a `service.name` attribute to every span. |
| `autoCapture` | `boolean \| ('openai' \| 'anthropic' \| 'langchain')[]` | off | `true` for every installed integration, or a list. See [Auto-capture](auto-capture.md). |
| `modules` | `{ openai?, anthropic?, langchain? }` | none | The module objects to instrument when your app imports them as ESM. See [Auto-capture](auto-capture.md#nodejs). |
| `tracerProvider` | provider, or `(processor) => provider` | none | Attach to your own OpenTelemetry provider. See [OpenTelemetry](integrations/opentelemetry.md). |
| `debug` | `boolean` | `false` | Print one line per span the server rejects, with its batch index and the server's reason (a one-line summary per batch is printed either way), and flush timeouts. |
| `flushInterval` | `number` (ms) | `1000` | How long after the first queued copy the sender posts a batch. A batch also goes out as soon as 500 copies are queued. |
| `timeout` | `number` (ms) | `5000` | Timeout of each HTTP attempt. |
| `retryDelays` | `number[]` (ms) | `[500, 1000, 2000]` | Wait before each retry. The default makes at most four attempts. |

```js
import { init } from 'cloudbyte-tracer';

const tracer = init({
  serviceName: 'billing-agent',
  captureContent: true,
  flushInterval: 2000,
  timeout: 10_000,
  retryDelays: [1000, 2000, 4000, 8000],
});
await tracer.shutdown();
```

Unit note: **Python uses seconds and Node uses milliseconds** for every duration, including `flush()` and `shutdown()` timeouts.

Node does not validate option names at runtime; TypeScript does at compile time. An unknown option is ignored.

## Invalid configuration

The SDK never throws because of configuration. Instead:

| Problem | Result |
| --- | --- |
| No key, or a blank key | Tracing disabled; `cloudbyte_tracer: tracing disabled (missing key or disabled configuration)` |
| `CLOUDBYTE_DISABLED` is truthy, or `disabled: true` (Node) | Same as above |
| `base_url` / `baseUrl` is not an `http(s)` URL with a host, or contains credentials, a query or a fragment | Tracing disabled; Python: `tracing disabled: invalid configuration: base_url must be an http:// or https:// URL` (or `base_url cannot contain credentials, query or fragment`). Node: `tracing disabled: invalid configuration: baseUrl must be an http:// or https:// URL without credentials, query or fragment`. The URL itself is never printed. |
| Python `flush_interval`, `max_batch`, `timeout` or `retry_delays` that is not a number (a list of numbers for `retry_delays`) | Tracing disabled; for example `tracing disabled: invalid configuration: flush_interval must be a number, got a value of type str` |
| Unknown Python option | Tracing disabled; `tracing disabled: unknown option 'flush_intervall' (did you mean 'flush_interval'?)`. Several unknown options are all named. |

Up to 0.3.0, every row above except the last printed `tracing disabled (missing key or disabled configuration)`.
| A key with the wrong format | The tracer starts, the server answers 401 to the first batch, and the tracer stops sending: `cloudbyte_tracer: HTTP 401: access denied; not sending further spans` |

A disabled tracer is a complete no-op: spans open and close, decorators run your functions, `flush()` and `shutdown()` return immediately.

## Recommended settings

| Environment | Suggested configuration |
| --- | --- |
| Local development | Key in your shell or a `.env` file excluded from git. `debug=True` / `debug: true` while you integrate. |
| Unit tests and CI | `CLOUDBYTE_DISABLED=true`, unless the test is about tracing. |
| Long-running services | Defaults. Call `shutdown()` from your shutdown handler. |
| Serverless functions | Defaults, plus `flush()` before each invocation returns. See [Serverless and jobs](integrations/serverless-and-jobs.md). |
| Batch jobs | `flush(timeout=60)` / `await flush(60000)` before exit. See [Delivery and shutdown](delivery-and-shutdown.md#batch-jobs). |
| Sensitive data | `capture_content=False` / `captureContent: false`, or a `redact` hook. See [Privacy and redaction](privacy-and-redaction.md). |
| High-volume bursts | Larger `flush_interval` / `flushInterval` (fewer, bigger requests, which helps stay under 120 requests a minute per agent). |

## Limits

These limits are fixed. The SDK applies most of them before sending so that spans are not rejected.

| Limit | Value | SDK behaviour |
| --- | --- | --- |
| Span name, model name | 200 characters | Cut to fit |
| Error message | 4,096 characters | Cut to fit |
| Input or output | 64 KB stored | Content whose JSON is larger is sent as a string of its first ~70,000 bytes; the server cuts it to 64 KB and flags the span as truncated |
| Attributes | 32 KB per span | Largest attributes dropped until they fit |
| Token counts | 0 to 2,147,483,647, integers | Clamped; invalid values left out |
| Spans per request | 500 | Batches never exceed it |
| Request body | 5 MB | Batches are cut at about 4 MB; a single copy too big for one request is dropped |
| In-memory queue | 10,000 copies or 8 MB | Oldest copies dropped first, run-closing copies last, with one warning |
| Requests per agent | 120 per minute | 429 responses are retried after `Retry-After` |
| Spans per run | 2,000 | New spans beyond it are rejected by the server |
| Span age | Run retention, default 90 days | Older spans are rejected by the server |

See [Delivery and shutdown](delivery-and-shutdown.md) for how batching and retries work and the [HTTP API reference](reference/http-api.md#span-object) for the server side.
