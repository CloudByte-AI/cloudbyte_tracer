# Troubleshooting

Start with the SDK's own diagnostics. The SDK never raises into your code because of tracing problems; it prints one-line messages to stderr, prefixed `cloudbyte_tracer:`. Turn on `debug` for more detail (it never prints span content):

```python
import cloudbyte_tracer

tracer = cloudbyte_tracer.init(debug=True)
tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init({ debug: true });
await tracer.shutdown();
```

- [No runs appear in CloudByte](#no-runs-appear-in-cloudbyte)
- [Runs appear but steps are missing](#runs-appear-but-steps-are-missing)
- [A run stays "running"](#a-run-stays-running)
- [Model calls are not captured](#model-calls-are-not-captured)
- [Steps are in the wrong place in the tree](#steps-are-in-the-wrong-place-in-the-tree)
- [Inputs or outputs are empty or cut](#inputs-or-outputs-are-empty-or-cut)
- [Runtime guard problems](#runtime-guard-problems)
- [Message reference](#message-reference)

## No runs appear in CloudByte

Work through these in order:

1. **Is tracing on?** If stderr shows a line starting `tracing disabled`, the tracer is a no-op. Causes:
   - `tracing disabled (missing key or disabled configuration)`: `CLOUDBYTE_AGENT_KEY` is not set (or is empty) in the process that runs the agent, and no `api_key` / `apiKey` was passed. Check the environment of the actual process: services, containers and IDE run configurations often do not inherit your shell's variables. Or `CLOUDBYTE_DISABLED` is set to `1`, `true`, `yes` or `on`, or `disabled` was passed.
   - `tracing disabled: unknown option 'flush_intervall' (did you mean 'flush_interval'?)` (Python): a misspelled keyword argument. Fix the name it shows.
   - `tracing disabled: invalid configuration: ...`: an option has a bad value, and the message names it, for example `base_url must be an http:// or https:// URL` or `flush_interval must be a number, got a value of type str`. See [Invalid configuration](configuration.md#invalid-configuration).

   Up to 0.3.0, every one of these causes printed `tracing disabled (missing key or disabled configuration)`.
2. **Did the server accept the key?** `HTTP 401: access denied; not sending further spans` (or `HTTP 403: ...`) means:

   | Status | Cause | Fix |
   | --- | --- | --- |
   | 401 | The key is wrong, revoked or rotated | Copy the current key from the agent's page in CloudByte. |
   | 403 | The agent is disabled, or Agent Observability is off for the organisation | Enable the agent, or ask an organisation admin to enable the feature. |

   After a 401 or 403 the tracer stops sending for the rest of the process. **Restart the process** after fixing the cause.
3. **Does the process live long enough to send?** Spans are sent in the background about once a second. A script that exits normally is flushed automatically, but serverless handlers, killed processes and `os._exit()` / `process.exit()` are not. Call `flush()` before returning; see [Delivery and shutdown](delivery-and-shutdown.md).
4. **Can the process reach CloudByte?** `dropped N span(s) after 4 attempt(s): network error` (Python) or `retry budget exhausted; batch dropped` (Node) means the HTTPS requests failed. Check egress rules, proxies and `CLOUDBYTE_BASE_URL`.
5. **Is the base URL redirected?** The SDKs never follow redirects, so your key is never sent to another host. A redirect prints `server refused N span(s) (HTTP 301, not retried): redirects are not followed; set the base URL to the final address`. Point `CLOUDBYTE_BASE_URL` at the final address. (Up to 0.3.0, Node retried a redirect as a network error and then printed `retry budget exhausted; batch dropped`.)
6. **Are you looking at the right agent and time range?** Runs are listed under the agent the key belongs to, by the time the run started.

## Runs appear but steps are missing

- **The process exited before everything was sent.** Python prints `flush timed out with N span(s) still unsent`; in Node, `flush()` resolves to `false`. Give `flush()` / `shutdown()` a longer timeout before exiting, for example `flush(timeout=60)` / `await flush(60_000)`. See [Batch jobs](delivery-and-shutdown.md#batch-jobs).
- **The step never ended.** A span is sent when it ends. Spans whose `with` block or callback has not finished, streams that were never read to the end or closed, and Node promises that were never awaited are not sent. See [Streaming](auto-capture.md#streaming).
- **The server rejected the span.** Each batch with rejected spans prints one line, for example `server rejected 2 of 50 span(s) in a batch (first: ended_at is before started_at); turn on debug to list each`. With `debug` on, one more line per rejected span gives its batch index and the server's reason: `server rejected span at batch index N: <reason>`. (Up to 0.3.0, rejections were reported only with `debug` on.) Common causes: the run already has 2,000 steps, or the span started before the retention window. See the [rejection messages](reference/http-api.md#response).
- **The queue overflowed.** `queue full; dropping oldest spans to keep tracing memory bounded` means spans were produced faster than they could be sent while the sender was held up (usually by a network outage or rate limiting). The queue holds 10,000 copies or 8 MB.
- **Rate limiting.** An agent may send 120 requests a minute. Many processes sharing one agent key can hit this; raise `flush_interval` / `flushInterval` so that each request carries more spans.

## A run stays "running"

A run is finished when its root span's end copy arrives. If it never does, the run shows as running and, after 24 hours without new steps, as incomplete.

- The process was killed, or exited without flushing, while the root span was open or right after it closed. Make sure the root `with` block or `withSpan` callback finishes and `flush()` runs before exit.
- Since 0.1.1 the root's end copy is sent ahead of everything else queued, so even a short flush deadline finishes the run. If you are on 0.1.0, upgrade.

## Model calls are not captured

- **Auto-capture is off.** Pass `auto_capture=True` (or a list of integrations) / `autoCapture: true`.
- **The integration is not installed.** stderr shows `integration unavailable: <name>` or `auto-capture unavailable; check optional dependencies`. Install the extra, for example `pip install "cloudbyte-tracer[openai]"`, or in Node the OpenInference and OpenTelemetry peer packages. See [Installation](installation.md).
- **Node ES modules.** In an ESM application, pass the imported client modules: `init({ autoCapture: ['openai'], modules: { openai: OpenAI } })`. See [Why `modules` is needed](auto-capture.md#why-modules-is-needed).
- **The client was used before `init()`.** Call `init()` first, at startup.
- **Another instrumentation got there first.** `integration already instrumented; skipping <name>` means another OpenTelemetry setup already instruments that library. See [Coexisting with other OpenTelemetry users](auto-capture.md#coexisting-with-other-opentelemetry-users).
- **A second tracer.** Only one tracer per process can own auto-capture. A second one prints `auto-capture unavailable: another tracer in this process already owns it; this tracer traces manually only`. Create the tracer once and share it. (Up to 0.3.0, this printed `auto-capture unavailable; check optional dependencies`, although the dependencies were installed.)
- **An unsupported library or version.** Only OpenAI, Anthropic and LangChain/LangGraph are captured automatically, within the version ranges in [Installation](installation.md). Trace anything else with [manual spans](manual-tracing.md).

## Steps are in the wrong place in the tree

- **A separate run instead of a child step.** The parent was not active where the child was created. In Python, context does not cross threads unless you carry it (`bind_context`, or `contextvars.copy_context()`); see [Threads in Python](manual-tracing.md#threads-in-python). In Node, callbacks registered outside the active span (some event emitters and queue libraries) lose it; pass `parent` explicitly. See [Propagate context](manual-tracing.md#propagate-context).
- **LangChain or LangGraph steps are not under your root span.** Open your root span with the same tracer that owns auto-capture; the SDK bridges LangChain's callback context to the active span.
- **Steps from another process.** Context does not travel between processes; each process's spans form their own run.

## Inputs or outputs are empty or cut

- `capture_content=False` / `captureContent: false`, or `CLOUDBYTE_CAPTURE_CONTENT=false`, turns off all inputs and outputs.
- Your `redact` hook returned `None` / `undefined` for that field, or raised an exception (which drops the field).
- The organisation or agent has content storage turned off in CloudByte, or content retention has passed (30 days by default) while the run itself is kept longer (90 days by default).
- Values over 64 KB are sent as a cut string, and the app shows them as truncated.

## Runtime guard problems

> Requires 0.3.0. See [Runtime guard](runtime-guard.md).

- **Every guarded call fails with `policy_unavailable`.** With `enforce=True`, the guard refuses calls when it has no usable policy. Check that the key works (see above) and that `CLOUDBYTE_BASE_URL` uses `https` (or `http` on a loopback host), and call `refresh()` at startup to load the policy before the first call.
- **Nothing is ever blocked.** Enforcement needs both `enforce=True` in your code and the agent's policy mode set to Enforce in CloudByte. Otherwise decisions are recorded as `would_ask` / `would_block` only.
- **`approval_required` from `run` (Python) or `runSync` (Node).** Synchronous wrappers cannot wait for an approval. Use `run_async` (Python) or `run` (Node) with an `approve` callback.
- **A source is not linked.** Evidence links only within the same run and from the same guard; other evidence marks the call's lineage as incomplete.
- **Warnings about approved destinations.** `N approved destination(s) ... ignored` means list entries had a scheme, port, wildcard or IP address; use plain host names such as `api.example.com`.

## Message reference

"Debug" messages appear only with `debug` on.

| Message | Meaning |
| --- | --- |
| `tracing disabled (missing key or disabled configuration)` | No key, or tracing was switched off. The tracer is a no-op. See [No runs appear](#no-runs-appear-in-cloudbyte). |
| `tracing disabled: unknown option 'x' (did you mean 'y'?)` | Python: a misspelled keyword argument. The tracer is a no-op. |
| `tracing disabled: invalid configuration: <option> must be ...` | An option has a bad value. The tracer is a no-op. |
| `HTTP 401: access denied; not sending further spans` (also 403) | The key was refused; the tracer has stopped. |
| `dropped N span(s) after N attempt(s): ...` (Python), `retry budget exhausted; batch dropped` (Node) | A batch failed after all retries (network errors, 5xx or repeated 429). |
| `server refused N span(s) (HTTP 4xx, not retried): request refused` | The server refused the whole request. (Up to 0.3.0, Node printed `batch refused (HTTP 4xx)`, with `debug` only.) |
| `server refused N span(s) (HTTP 3xx, not retried): redirects are not followed; ...` | The base URL redirects; set it to the final address. |
| `server rejected N of M span(s) in a batch (first: <reason>)...` | Individual spans in a batch were rejected; see the [rejection messages](reference/http-api.md#response). Printed once per batch. |
| `server rejected span at batch index N: <reason>` (debug) | One line per rejected span. |
| `queue full; dropping oldest spans to keep tracing memory bounded` | The in-memory queue overflowed. |
| `span 'name' is larger than the queue limit; dropping it`, `copy exceeds request byte limit; dropping it` | A single span was too large to send. |
| `flush timed out with N span(s) still unsent` (Python), `flush timed out` (Node, debug) | `flush()` reached its timeout. |
| `unknown span kind 'x' for span 'name'; using 'custom'` | Python: an unknown `kind`. |
| `ignoring status 'x' on span 'name'; use 'ok', 'error' or 'unset'` | Python: an unknown status. |
| `ignoring input_tokens='x' on span 'name': it must be a non-negative integer` | Python: an invalid usage value. |
| `dropping span 'name': it cannot be encoded as JSON: ...` | Python: a value could not be serialised. |
| `integration unavailable: <name>` | Auto-capture could not load that integration. |
| `integration already instrumented; skipping <name>` | Another instrumentation already patches that library. |
| `auto-capture unavailable; check optional dependencies` | Auto-capture could not start (missing packages, or a provider it cannot attach to); the tracer traces manually only. |
| `auto-capture unavailable: another tracer in this process already owns it; ...` | A second tracer asked for auto-capture; it traces manually only. |
| `ignoring attribute 'key' on span 'name': objects cannot be stored ...` | Node: `setAttribute` was given a plain object; serialise it first. |
| `agent security fingerprints need a secret of at least 32 bytes; ...` | `security_run_attributes` left the fingerprints out. |
| `approved destinations must be a list of hostnames; no destination is approved` | `approved_destinations` / `approvedDestinations` was not a list. |

## Getting help

When reporting a problem, include the SDK and runtime versions (`cloudbyte_tracer.__version__` / `version`, `python --version` / `node --version`), the `cloudbyte_tracer:` stderr lines with `debug` on, and a trace ID from CloudByte if a run arrived. Never include your agent key.
