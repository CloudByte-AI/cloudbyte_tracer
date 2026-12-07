# Changelog

The Python package (`cloudbyte-tracer` on PyPI, imported as `cloudbyte_tracer`) and the Node.js package (`cloudbyte-tracer` on npm) are released together with the same version number and the same features.

## Version matrix

| Version | Released | PyPI | npm | Highlights |
| --- | --- | --- | --- | --- |
| **0.3.1** | 2026-12-07 | yes | yes (`latest`) | Clearer diagnostics: bad options named, rejected spans reported, Node refuses redirects |
| 0.3.0 | 2026-12-02 | yes | yes | Security metadata, destination allowlist, and the runtime guard |
| 0.2.0 | (not published) | no | no | Runtime guard; shipped to users as part of 0.3.0 |
| 0.1.1 | 2026-11-27 | yes | yes | Run-closing copies sent first |
| 0.1.0 | 2026-11-26 | yes | yes | First release |

### Features by version

| Feature | Since |
| --- | --- |
| Manual spans: `init`, `span` / `withSpan`, `trace`, `flush`, `shutdown` | 0.1.0 |
| Auto-capture for OpenAI, Anthropic, LangChain/LangGraph | 0.1.0 |
| Content capture switch and `redact` hook | 0.1.0 |
| Your own OpenTelemetry provider (`tracer_provider` / `tracerProvider`) | 0.1.0 |
| Root end copies sent first; runs finish even when a flush deadline cuts sending short | 0.1.1 |
| `RuntimeGuard`, `RuntimeGuardError`, `GET /v1/agent-runtime-policy` | 0.3.0 |
| Destinations on guarded calls, `approved_destinations` / `approvedDestinations` | 0.3.0 |
| `security_run_attributes` / `securityRunAttributes`, `security_tool_attributes` / `securityToolAttributes` | 0.3.0 |

### Runtime support

| | 0.1.x | 0.3.x |
| --- | --- | --- |
| Python | 3.10 to 3.14 | 3.10 to 3.14 |
| Node.js | 20 or later | 20 or later |
| OpenTelemetry (Python extras) | `opentelemetry-sdk` 1.45 or later, below 2 | same |
| OpenTelemetry (Node peers) | `@opentelemetry/sdk-trace-base` and `context-async-hooks` 2.x, `@opentelemetry/api` 1.9 or later | same |

Integration package ranges: [Installation](installation.md).

### Server compatibility

CloudByte's hosted service supports every version. A self-hosted CloudByte server needs:

| SDK feature | Server requirement |
| --- | --- |
| Tracing (0.1.0) | Agent Observability ingest (`POST /v1/agent-spans`) |
| Root end copies first (0.1.1) | A server that never lets a copy without `ended_at` change an ended span (Agent Observability, November 2026 or later). On older servers, runs may show as running. |
| Runtime guard, security metadata (0.3.0) | The Agent Security release with `GET /v1/agent-runtime-policy`. Without it, the guard has no policy: under `enforce=True` every guarded call is refused with `policy_unavailable`, and security attributes are stored as ordinary attributes. |

## 0.3.1 (2026-12-07)

Clearer diagnostics. No API changes. Both SDKs print the same new messages.

Changed:

- **Bad options are named.** Python: an unknown keyword argument prints `tracing disabled: unknown option 'flush_intervall' (did you mean 'flush_interval'?)`, and a bad value prints `tracing disabled: invalid configuration: <option> must be ...`. Both SDKs name an invalid base URL the same way, without printing the URL. Previously all of these printed `tracing disabled (missing key or disabled configuration)`, which is now kept for a missing key or disabled tracing only. See [Invalid configuration](configuration.md#invalid-configuration).
- **A second auto-capture tracer says so.** It prints `auto-capture unavailable: another tracer in this process already owns it; this tracer traces manually only` instead of `auto-capture unavailable; check optional dependencies`.
- **Rejected spans are reported by default.** Each batch with spans the server rejected prints one line: `server rejected N of M span(s) in a batch (first: <reason>); turn on debug to list each`. With `debug`, one more line per rejected span gives its batch index and reason: `server rejected span at batch index N: <reason>`. Previously rejections were printed only with `debug`, and Node printed only the count.
- **Node refuses redirects without retrying**, as Python does: `server refused N span(s) (HTTP 302, not retried): redirects are not followed; set the base URL to the final address`. Previously Node retried a redirect as a network error. Neither SDK has ever followed a redirect or sent the key to another host. Python prints the same new hint for a redirect.
- **Node reports a refused batch (4xx) without `debug`**, with Python's message: `server refused N span(s) (HTTP 400, not retried): request refused`. Previously `batch refused (HTTP 400)`, with `debug` only.
- **Node `setAttribute` drops plain objects** with a warning (`ignoring attribute 'key' on span 'name': objects cannot be stored as attribute values; ...`) instead of storing `[object Object]`. Arrays, `null` and objects with their own string form (such as `Date`) are still converted with `String()`.

## 0.3.0 (2026-12-02)

Includes everything listed under 0.2.0, which was not published separately.

Added:

- **Destination metadata** on guarded calls: pass `destination={url, provider, region}` / `destination: {...}`. Only the DNS host, provider and region are recorded (never the path, query, credentials, port or an IP address), with the state `attempted` or `dispatched`. See [Destinations](agent-security.md#destinations).
- **Destination allowlist**: `approved_destinations` / `approvedDestinations` on `RuntimeGuard`. With a list set, any guarded call that names a destination is checked, whatever its action, and a host not on the list follows the egress policy. Invalid entries (schemes, ports, wildcards, IP addresses) are ignored with a warning; a value that is not a list approves nothing. Without a list, the guard behaves as in 0.2.0. See [Destination allowlist](agent-security.md#destination-allowlist).
- **`security_run_attributes` / `securityRunAttributes`**: HMAC fingerprints of the end user, session and system prompt (with an app-only secret of at least 32 bytes), plus model, tools and, optionally, installed AI framework versions, for the run's root span. A missing or short secret leaves the fingerprints out with one warning. See [Run attributes](agent-security.md#run-attributes).
- **`security_tool_attributes` / `securityToolAttributes`** for tool and model spans you trace yourself. See [Tool attributes](agent-security.md#tool-attributes).
- Python: `__all__` exports the security helpers.

Changed: nothing for applications that do not use the new helpers or `RuntimeGuard`.

## 0.2.0 (not published)

Published as part of 0.3.0.

Added:

- **`RuntimeGuard`** (Python and Node): explicit wrappers for model and tool calls (`run`, `run_async` / `runSync`, `run`) that check each call against the agent's policy: Off, Ask (asynchronous approval through your `approve` callback) or Deny, for the actions `model`, `egress`, `credential_read`, `configuration_write` and `destructive_tool`. See [Runtime guard](runtime-guard.md).
- The guard enforces only when your code opts in (`enforce=True`) **and** the agent's policy mode is Enforce. With the opt-in and no usable policy, guarded calls are refused (`policy_unavailable`).
- Trust lineage: `source()` records where content came from, and the evidence it returns links later calls to it.
- Policy from `GET /v1/agent-runtime-policy` with the agent key: background refresh, `Retry-After` honoured with jittered back-off, 30 seconds of grace on transient errors, and the cached policy cleared at once on 401/403. Redirects are refused.
- Input limits under enforcement: 256 KiB, 8,192 values, depth 24, 512 entries per array or object. Larger inputs are refused for protected calls.
- Injection signals in model input and output, from a rule catalog shared with the server.

Unchanged: auto-capture records calls and never blocks them. Applications that do not use `RuntimeGuard` behave as on 0.1.1.

## 0.1.1 (2026-11-27)

Changed:

- **Run-closing copies are sent first.** A root span's end copy, which marks its run as finished, is sent ahead of everything else queued, and is the last to be dropped if the queue overflows. A run now finishes even when a flush deadline cuts sending short. Previously such runs could stay "running".
- Documentation: flush guidance for batch jobs.
- Python: the `test` extra was removed from the published package.

## 0.1.0 (2026-11-26)

First release of the Python and Node.js SDKs:

- Manual tracing with spans of kind `agent`, `llm`, `tool`, `retrieval` and `custom`.
- Auto-capture of OpenAI, Anthropic and LangChain/LangGraph calls through OpenInference, on a private OpenTelemetry provider.
- Background sending with batching, retries, rate-limit handling and a bounded queue.
- Content capture switch and `redact` hook.
- `CLOUDBYTE_AGENT_KEY`, `CLOUDBYTE_BASE_URL`, `CLOUDBYTE_CAPTURE_CONTENT` and `CLOUDBYTE_DISABLED` environment variables.

## Upgrading

- **0.3.0 to 0.3.1**: no code changes needed. Only the stderr diagnostics changed; update any log alerts that match the old messages.
- **0.1.x to 0.3.0**: no changes needed. Install the new version; new features are opt-in.
- **0.1.0 to 0.1.1**: no changes needed.
