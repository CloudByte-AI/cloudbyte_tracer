# HTTP API reference

The SDKs talk to CloudByte over two HTTP endpoints. You only need this page if you are sending spans from a language without an SDK, writing a proxy, or debugging a delivery problem. With the Python or Node.js SDK, everything here is handled for you.

| Endpoint | Purpose | Rate limit per agent |
| --- | --- | --- |
| [`POST /v1/agent-spans`](#post-v1agent-spans) | Send span copies | 120 requests a minute |
| [`GET /v1/agent-runtime-policy`](#get-v1agent-runtime-policy) | Read the runtime guard policy (0.3.0) | 180 requests a minute |

Base URL: `https://api.cloudbyte.ai` (the SDKs' default; override with `CLOUDBYTE_BASE_URL`).

## Authentication

Both endpoints take the agent key as a bearer token:

```text
Authorization: Bearer cbagt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

A key is `cbagt_` followed by 32 letters or digits. Keys are checked on every request (nothing is cached), so a rotated or disabled key stops working on the next request.

| Status | Body | Meaning |
| --- | --- | --- |
| `401` | `{"error":"Invalid or missing agent key"}` | No header, a malformed key, or an unknown key. |
| `403` | `{"error":"Agent is disabled"}` | The agent was disabled in CloudByte. |
| `403` | `{"error":"Agent Observability is not enabled for this organization"}` | The feature is off for the organisation. |

The SDKs stop sending permanently after a `401` or `403`; see [Delivery and shutdown](../delivery-and-shutdown.md#authentication-failures).

## Rate limiting

Each agent has a token bucket that refills continuously. Over the limit, the server answers:

```text
HTTP/1.1 429 Too Many Requests
Retry-After: 3

{"error":"Rate limit exceeded"}
```

`Retry-After` is a whole number of seconds, at least 1. The SDKs wait that long (at most 60 seconds) and retry.

## `POST /v1/agent-spans`

Sends a batch of span copies.

### Request

```text
POST /v1/agent-spans
Authorization: Bearer cbagt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
Content-Type: application/json
User-Agent: my-client/1.0

{"spans": [ <span>, ... ]}
```

- The body must be a JSON object with a `spans` array of **1 to 500** span objects.
- The body may be at most **5 MB**. Any `Content-Type` is accepted; the body is always parsed as JSON.
- `User-Agent: cloudbyte-tracer-<python|js>/<version> (<runtime>)` is recorded as the agent's SDK version. Other values are accepted and record nothing.

### Span object

One span copy. A span can be sent more than once (for example, once when it starts and once when it ends); copies with the same `span_id` are merged.

| Field | Type | Required | Rules |
| --- | --- | --- | --- |
| `trace_id` | string | yes | 1 to 64 characters. One trace is one run. The SDKs use 32 hex characters. |
| `span_id` | string | yes | 1 to 64 characters, unique within the agent. The SDKs use 16 hex characters. |
| `parent_span_id` | string or null | no | 1 to 64 characters. Absent or `null` for the run's root span. |
| `name` | string | yes | 1 to 200 characters. |
| `kind` | string | yes | `agent`, `llm`, `tool`, `retrieval` or `custom`. |
| `started_at` | string | yes | ISO 8601 with a timezone (`Z` or `±hh:mm`), for example `2026-12-03T10:15:00.123456+00:00`. Digits beyond milliseconds are dropped. |
| `ended_at` | string or null | no | Same format, not before `started_at`. Absent or `null` while the span is running. |
| `status` | string or null | no | `ok`, `error` or `unset`. |
| `error` | object or null | no | `{"type": string, "message": string}`. The message is cut to 4,096 characters. |
| `model` | string or null | no | At most 200 characters. |
| `usage` | object or null | no | `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`: each a non-negative integer up to 2,147,483,647, or `null`. |
| `input` | any JSON | no | Kept up to 65,536 bytes of JSON text; longer values are cut (see below). |
| `output` | any JSON | no | Same as `input`. |
| `input_truncated` / `output_truncated` | boolean | no | Ignored: the server sets its own flags. |
| `attributes` | object or null | no | Values must be strings, finite numbers or booleans. At most 32 KB of JSON text. Two names are reserved; see [Span attributes](span-attributes.md). |

Cleaning and limits:

- `NUL` characters are removed and unpaired UTF-16 surrogates are replaced with `U+FFFD` in all text, so they never cause a rejection. In `trace_id`, `span_id` and `parent_span_id` they cause a rejection instead, so that two different IDs can never merge.
- An `input` or `output` longer than 65,536 bytes of JSON text is stored as a JSON **string** holding the longest prefix of that text that fits, and its `*_truncated` flag is set.
- Content may be masked before storage (detected secrets and personal data, according to the organisation's settings) and is not stored at all when the organisation or agent has content storage turned off.

### Merging copies

- Fields from a later copy fill in or replace earlier values; an absent or `null` field keeps the stored value.
- A copy without `ended_at` never changes a span that has already ended, so copies can arrive in any order.
- A run is **running** until its root span has ended, and is shown as **incomplete** after 24 hours without new spans.

### Response

`200 OK`, even when some spans were rejected:

```json
{"accepted": 2, "rejected": [{"index": 2, "error": "kind must be one of agent, llm, tool, retrieval, custom"}]}
```

`index` is the span's position in the request's `spans` array. A rejected span is not stored; resending it unchanged gives the same result.

Rejection messages:

| `error` | Cause |
| --- | --- |
| `span must be an object` | The array item is not an object. |
| `<field> is required` | `trace_id`, `span_id`, `kind`, `name` or `started_at` is missing or `null`. |
| `trace_id must be 1 to 64 characters` (also `span_id`, `parent_span_id`) | Wrong type or length. |
| `<field> contains characters that cannot be stored` | An ID contains `NUL` or an unpaired surrogate. |
| `kind must be one of agent, llm, tool, retrieval, custom` | Unknown kind. |
| `name must be 1 to 200 characters` | |
| `<field> must be an ISO-8601 string` | `started_at` or `ended_at` is not a string. |
| `<field> must include a timezone (Z or ±hh:mm)` | A timestamp without a zone. |
| `<field> is not a valid date` | Not ISO 8601, or not a real calendar date. |
| `ended_at is before started_at` | |
| `status must be ok, error or unset` | |
| `error must be { type, message } with string values` | |
| `model must be at most 200 characters` | |
| `usage must be an object` | |
| `usage.<key> must be a non-negative integer` / `usage.<key> must be at most 2147483647` | |
| `input must be valid JSON` / `output must be valid JSON` | |
| `attributes must be an object of string, number or boolean values` | Nested objects, arrays or `null` values. |
| `attributes must be at most 32 KB` | |
| `span must be valid JSON` | Too deeply nested to process. |
| `started_at is older than the retention period` | The span started before the organisation's run retention window (default 90 days). |
| `span_id already belongs to another trace` | The `span_id` was already stored with a different `trace_id`. |
| `run has reached the 2,000-step limit` | The run already holds 2,000 spans; new spans are refused, updates to stored ones are accepted. |

### Errors for the whole request

All error bodies are `{"error": "<message>"}`.

| Status | `error` | Retry? |
| --- | --- | --- |
| `400` | `Body is not valid JSON` | No |
| `400` | `Body must be { "spans": [...] }` | No |
| `400` | `A batch must contain 1 to 500 spans` | No |
| `401` / `403` | See [Authentication](#authentication) | No |
| `413` | `Request body is larger than 5 MB` | No: split the batch |
| `429` | `Rate limit exceeded` | After `Retry-After` |
| `500` | `Internal error` | Yes, with back-off |

### Example

<!-- check: run -->
```python
import json
import os
import urllib.request
from datetime import datetime, timezone

now = datetime.now(timezone.utc).isoformat()
body = {
    "spans": [
        {
            "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
            "span_id": "00f067aa0ba902b7",
            "parent_span_id": None,
            "name": "answer_question",
            "kind": "agent",
            "started_at": now,
            "ended_at": now,
            "status": "ok",
            "input": {"question": "What is 2 + 2?"},
            "output": "4",
        }
    ]
}
request = urllib.request.Request(
    os.environ.get("CLOUDBYTE_BASE_URL", "https://api.cloudbyte.ai").rstrip("/") + "/v1/agent-spans",
    data=json.dumps(body).encode(),
    headers={
        "Authorization": f"Bearer {os.environ['CLOUDBYTE_AGENT_KEY']}",
        "Content-Type": "application/json",
    },
    method="POST",
)
with urllib.request.urlopen(request, timeout=10) as response:
    print(json.load(response))  # {'accepted': 1, 'rejected': []}
```

The same request with curl:

<!-- check: skip (shell) -->
```bash
curl -sS https://api.cloudbyte.ai/v1/agent-spans \
  -H "Authorization: Bearer $CLOUDBYTE_AGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"spans":[{"trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","span_id":"00f067aa0ba902b7","name":"answer_question","kind":"agent","started_at":"2026-12-03T10:00:00Z","ended_at":"2026-12-03T10:00:01Z","status":"ok"}]}'
```

### Writing your own client

If you send spans without an SDK, follow what the SDKs do:

- Batch spans (up to 500 per request, well under 5 MB) instead of one request per span.
- Send each span once when it ends. For long runs, also send the root span when it starts, without `ended_at`, so the run appears as running.
- Retry `429` after `Retry-After` and `5xx` and network errors with back-off. Do not retry other `4xx`.
- Do not follow redirects with the key attached.
- Generate random IDs: 16 random bytes as hex for `trace_id`, 8 for `span_id`.

## `GET /v1/agent-runtime-policy`

> Used by the runtime guard, from 0.3.0. See [Runtime guard](../runtime-guard.md).

Returns the agent's resolved runtime policy: the organisation's defaults with the agent's own settings on top.

```text
GET /v1/agent-runtime-policy
Authorization: Bearer cbagt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

### Response

`200 OK` with `Cache-Control: private, no-store`:

```json
{
  "version": 1,
  "catalog_version": 1,
  "agent_id": 42,
  "ttl_seconds": 60,
  "revisions": {"org": 3, "agent": 1},
  "policy": {
    "detect": "flag",
    "mode": "observe",
    "model": "ask",
    "egress": "ask",
    "credential_read": "deny",
    "configuration_write": "ask",
    "destructive_tool": "ask"
  }
}
```

| Field | Description |
| --- | --- |
| `version` | Response format version, `1`. |
| `catalog_version` | Version of the server's injection rule catalog. |
| `agent_id` | The agent the key belongs to. |
| `ttl_seconds` | How long a client may use the policy before refreshing. The SDKs refresh about every 20 seconds. |
| `revisions` | Revision counters of the organisation and agent settings; `0` when never set. |
| `policy.detect` | `flag` or `off`: whether injection signals are reported. |
| `policy.mode` | `observe` (record what would happen) or `enforce` (block or hold calls, when the SDK also opts in). |
| `policy.<action>` | For `model`, `egress`, `credential_read`, `configuration_write`, `destructive_tool`: `off`, `ask` or `deny`. |

The values shown are the defaults when nothing has been configured.

### Errors

Authentication and rate limiting as above (180 requests a minute). `500 {"error":"Runtime policy unavailable"}` when the policy cannot be read; the SDKs keep the last good policy for a short grace period and then fail closed. See [Runtime guard](../runtime-guard.md#policy-and-enforcement).
