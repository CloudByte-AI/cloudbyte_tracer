# Span attributes

Attributes are flat key/value pairs on a span: keys are strings, values are strings, finite numbers or booleans. You set them with `attributes=` / `attributes:` when opening a span and with `set_attribute` / `setAttribute`. This page lists the names the SDKs and CloudByte give a meaning to. Every other name is yours and is stored as given.

Rules for all attributes (details in [Manual tracing](../manual-tracing.md#attribute-rules)):

- Values of other types are dropped when the span is sent (in Node, `setAttribute` first converts arrays and objects with their own string form with `String()`, and drops plain objects with a warning).
- String values pass through your `redact` hook with the field name `attributes.<key>`.
- The SDKs keep a span's attributes under 32 KB of JSON text by dropping the largest values first; the server rejects a span with more.
- Attributes are sent even when content capture is off, so do not put prompts, documents or personal data in them.

## Set by the SDK

| Name | Set on | Value |
| --- | --- | --- |
| `service.name` | Every span, when `service_name` / `serviceName` is configured | The configured service name. Replaces a `service.name` attribute you set yourself. |

Auto-captured spans also carry the non-content attributes of the OpenTelemetry span they were converted from (for example `llm.provider`, `llm.system`, `openinference.span.kind`). Content-bearing namespaces are never copied; see [Auto-capture](../auto-capture.md#what-is-recorded).

## Reserved by CloudByte

Two names carry structured metadata as a JSON **string**. CloudByte reads them, turns them into security information, and removes them from the attributes it stores, so they do not appear in the span's attribute list in the app. Produce them with the SDK helpers rather than by hand; the format is versioned (`.v1`) and may gain fields.

### `cloudbyte.injection.v1`

> Written by the [runtime guard](../runtime-guard.md#what-is-recorded), 0.3.0.

Trust lineage and injection signals of a guarded call or source:

```json
{"source": "web", "parents": ["00f067aa0ba902b7"], "incomplete": false, "operation": "egress", "decision": "would_ask", "signals": [{"kind": "indirect_injection", "label": "instruction_override", "field": "input"}]}
```

| Field | Meaning |
| --- | --- |
| `source` | Where the content came from: `user`, `system`, `local`, `web`, `email`, `document`, `retrieval`, `external_tool`, `model`, `tool` or `unknown` |
| `parents` | Span IDs, in the same run, of the evidence the call depended on |
| `incomplete` | `true` when some evidence was ignored (foreign, from another run, or too many) |
| `operation` | The guarded action: `model`, `egress`, `credential_read`, `configuration_write` or `destructive_tool` |
| `decision` | `null` (allowed), `would_ask`, `would_block`, `held`, `approved`, `denied`, `blocked` or `policy_unavailable` |
| `signals` | Up to 8 `{kind, label}` detections, with `field` for indirect signals |

Read on any span kind. Ignored when longer than 4,096 characters or not valid JSON. It never contains the payload or the matched text.

### `cloudbyte.security.v1`

> Written by [`security_run_attributes` / `securityRunAttributes`](../agent-security.md#run-attributes), [`security_tool_attributes` / `securityToolAttributes`](../agent-security.md#tool-attributes) and the runtime guard, 0.3.0.

Security context of a run or a call. Ignored when larger than 8,192 bytes or not valid JSON. Each field is read only on the span kind shown:

| Field | Read on | Value |
| --- | --- | --- |
| `config.model` | Root `agent` span | Model name |
| `config.tools` | Root `agent` span | Sorted list of tool names |
| `config.system_prompt` | Root `agent` span | HMAC-SHA256 fingerprint (64 hex characters) |
| `end_user` | Root `agent` span | HMAC-SHA256 fingerprint |
| `session` | Root `agent` span | HMAC-SHA256 fingerprint |
| `frameworks` | Root `agent` span | `[{ecosystem, name, version}]` for known AI libraries (`PyPI` or `npm`) |
| `destination` | `llm` and `tool` spans | `{host, provider, region, state}`, `state` being `attempted` or `dispatched` |
| `denied` | `tool` spans | `true` when the call was refused for lack of permission |

Values that do not match the expected form (for example a fingerprint that is not 64 hex characters, or an IP address as `host`) are ignored field by field.

## Read by CloudByte from ordinary attributes

A `tool` span is also counted as a permission denial, without `cloudbyte.security.v1`, when any of these hold:

| Attribute or field | Value |
| --- | --- |
| `http.response.status_code` | `401` or `403` (number) |
| `http.status_code` | `401` or `403` (number) |
| `error.type` (the span's `error`, not an attribute) | `permission_denied` |

So a tool span for an HTTP call can be marked with the standard OpenTelemetry attribute:

```python
from cloudbyte_tracer import init

tracer = init()
with tracer.span("support_turn", kind="agent"):
    with tracer.span("fetch_invoice", kind="tool") as span:
        span.set_attribute("http.response.status_code", 403)
        span.set_status("error", error_type="permission_denied", error_message="403 from billing API")
tracer.shutdown()
```

## Naming your own attributes

- Use dotted, lower-case names grouped by area: `app.tenant`, `retrieval.top_k`, `customer.plan`.
- Prefer the OpenTelemetry semantic-convention name where one exists (`http.response.status_code`, `user_agent.original`).
- Do not use the `cloudbyte.` prefix; it is reserved for CloudByte.
