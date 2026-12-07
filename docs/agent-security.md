# Agent security metadata

> **Requires 0.3.0.** Everything on this page was added in 0.3.0.

CloudByte Agent Security analyses your agent's runs for risky behaviour. These helpers give it extra, privacy-preserving facts that it cannot infer from content alone:

| Helper | Attach to | Tells CloudByte |
| --- | --- | --- |
| [`security_run_attributes` / `securityRunAttributes`](#run-attributes) | The root `agent` span of each run | Which model, tools and system prompt this run was configured with, which AI framework versions are installed, and pseudonymous end-user and session IDs |
| [`security_tool_attributes` / `securityToolAttributes`](#tool-attributes) | `tool` and `llm` spans you trace yourself | Where a call was sent (host, provider, region), and whether it was refused for lack of permission |
| [Destinations on guarded calls](#destinations) | `RuntimeGuard` wrappers | Where a wrapped call is going, whether it was dispatched |
| [Destination allowlist](#destination-allowlist) | `RuntimeGuard` option | Which hosts your agent may send to; others follow the egress policy |

All of it is metadata: no content, no raw user identifiers, no system prompt text. It is sent even when content capture is off.

## Run attributes

`security_run_attributes()` (Python) and `securityRunAttributes()` (Node) return a one-entry attribute map, `{"cloudbyte.security.v1": "<json>"}`, to pass as the `attributes` of the run's root span. CloudByte reads it only on a root span of kind `agent`.

| Python | Node | Type | Sent as |
| --- | --- | --- | --- |
| `secret` | `secret` | string, at least 32 bytes | Never sent. The HMAC key for the three fingerprints below. |
| `end_user_id` | `endUserId` | string | `end_user`: HMAC fingerprint |
| `session_id` | `sessionId` | string | `session`: HMAC fingerprint |
| `system_prompt` | `systemPrompt` | string | `config.system_prompt`: HMAC fingerprint |
| `model` | `model` | string | `config.model`, as given |
| `tools` | `tools` | list of strings, at most 64 | `config.tools`, de-duplicated and sorted |
| `frameworks` | `frameworks` | bool, default false | `frameworks`: installed versions of known AI libraries |

All parameters are keyword-only in Python and optional in both languages.

```python
import os

from cloudbyte_tracer import init, security_run_attributes

SYSTEM_PROMPT = "You are a support agent for Example Corp. Answer from the knowledge base only."

tracer = init()

security = security_run_attributes(
    secret=os.environ["CLOUDBYTE_SECURITY_SECRET"],  # app-only, at least 32 bytes
    end_user_id="user-8812",
    session_id="chat-5f2c",
    system_prompt=SYSTEM_PROMPT,
    model="gpt-4o-mini",
    tools=["search_kb", "create_ticket"],
    frameworks=True,
)

with tracer.span("support_turn", kind="agent", attributes={**security, "channel": "web"}):
    pass

tracer.shutdown()
```

```js
import { init, securityRunAttributes } from 'cloudbyte-tracer';

const SYSTEM_PROMPT = 'You are a support agent for Example Corp. Answer from the knowledge base only.';

const tracer = init();

const security = securityRunAttributes({
  secret: process.env.CLOUDBYTE_SECURITY_SECRET, // app-only, at least 32 bytes
  endUserId: 'user-8812',
  sessionId: 'chat-5f2c',
  systemPrompt: SYSTEM_PROMPT,
  model: 'gpt-4o-mini',
  tools: ['search_kb', 'create_ticket'],
  frameworks: true,
});

await tracer.withSpan(
  'support_turn',
  { kind: 'agent', attributes: { ...security, channel: 'web' } },
  async () => {},
);

await tracer.shutdown();
```

### Fingerprints and the secret

End-user IDs, session IDs and the system prompt are sent only as fingerprints: `HMAC-SHA256(secret, "cloudbyte-security:v1:<kind>\0<value>")`, hex-encoded, where `<kind>` is `end_user`, `session` or `system_prompt`. CloudByte can tell that two runs share a user, a session or a system prompt, and when a prompt changes, but cannot recover the values.

- Generate the secret once per agent (for example `python -c "import secrets; print(secrets.token_urlsafe(48))"`), store it in your secret manager, and give it to the application as an environment variable such as `CLOUDBYTE_SECURITY_SECRET`. It is not your agent key and must never be sent to CloudByte.
- Use the **same** secret on every instance of the agent, so fingerprints stay comparable across instances and restarts. Use a **different** secret per agent.
- The secret must be a string of at least 32 bytes (UTF-8). With a missing or shorter secret, the three fingerprints are left out, the rest is still returned, and one warning is printed per process: `agent security fingerprints need a secret of at least 32 bytes; end-user, session and system-prompt fingerprints were left out`.
- Values longer than 256 KiB are left out. Python and Node produce identical fingerprints for the same input, including strings with unpaired surrogates (hashed as U+FFFD).
- Rotating the secret makes new fingerprints unrelated to old ones.

### Model and tool names

`model` and each tool name must be 1 to 96 characters: letters, digits and `_ . : / -`, starting with a letter or digit. An invalid `model` is left out. If any tool name is invalid, or there are more than 64, the whole `tools` list is left out. Report the model and the tools the run was configured with, not every one it happened to call; CloudByte compares them across runs to spot configuration drift.

### Framework versions

With `frameworks=True` / `frameworks: true`, the helper reports the installed versions of these packages, when present:

| Python (from installed package metadata) | Node (resolved from `process.cwd()`) |
| --- | --- |
| `openai`, `anthropic`, `langchain`, `langchain-core`, `langgraph`, `google-genai`, `boto3` | `openai`, `@anthropic-ai/sdk`, `@langchain/core`, `@langchain/langgraph`, `@google/genai`, `ai` |

No other packages are listed. In Node, run the process from your application's directory so the packages resolve. Discovery reads the file system, so compute the attributes once at startup if only `frameworks` is static, or at least avoid recomputing them for every span.

### Size

The whole `cloudbyte.security.v1` value must stay under 8 KB; CloudByte ignores a larger one.

## Tool attributes

`security_tool_attributes()` / `securityToolAttributes()` return a `{"cloudbyte.security.v1": "<json>"}` map for a `tool` or `llm` span that you trace yourself, without the guard.

| Python | Node | Default | Meaning |
| --- | --- | --- | --- |
| `destination` | `destination` | none | `{url, provider, region}`. See [Destinations](#destinations). |
| `dispatched` | `dispatched` | `True` / `true` | The request was actually sent (`dispatched`), or only attempted (`attempted`). |
| `denied` | `denied` | `False` / `false` | The call was refused for lack of permission. Read on `tool` spans. |

```python
from cloudbyte_tracer import init, security_tool_attributes

tracer = init()

with tracer.span("support_turn", kind="agent"):
    with tracer.span(
        "fetch_invoice",
        kind="tool",
        attributes=security_tool_attributes(
            destination={"url": "https://billing.example.com/v1/invoices/42", "provider": "billing", "region": "eu-west-1"},
        ),
    ):
        pass  # make the HTTP call here

    with tracer.span("delete_customer", kind="tool") as span:
        try:
            raise PermissionError("403 from the CRM")
        except PermissionError as exc:
            span.record_error(exc)
            for key, value in security_tool_attributes(denied=True).items():
                span.set_attribute(key, value)

tracer.shutdown()
```

```js
import { init, securityToolAttributes } from 'cloudbyte-tracer';

const tracer = init();

await tracer.withSpan('support_turn', { kind: 'agent' }, async () => {
  await tracer.withSpan(
    'fetch_invoice',
    {
      kind: 'tool',
      attributes: securityToolAttributes({
        destination: {
          url: 'https://billing.example.com/v1/invoices/42',
          provider: 'billing',
          region: 'eu-west-1',
        },
      }),
    },
    async () => {
      // make the HTTP call here
    },
  );

  await tracer.withSpan('delete_customer', { kind: 'tool' }, async (span) => {
    span.recordError(new Error('403 from the CRM'));
    for (const [key, value] of Object.entries(securityToolAttributes({ denied: true })))
      span.setAttribute(key, value);
  });
});

await tracer.shutdown();
```

Each span carries one `cloudbyte.security.v1` value; setting it again replaces it. CloudByte also treats a `tool` span as denied when its error type is `permission_denied`, or its `http.response.status_code` or `http.status_code` attribute is 401 or 403. Repeated denials in a run are a signal of an agent probing for access.

## Destinations

A destination describes where a call goes: `{url, provider, region}`, all optional.

| Field | Accepted | Reported |
| --- | --- | --- |
| `url` | An absolute `http://` or `https://` URL whose host is a DNS name with an alphabetic top-level domain, up to 8,192 characters | The host only, lower-cased, without a trailing dot. Path, query, fragment, user name, password and port are never reported. IP addresses and single-label hosts such as `localhost` are not reported. |
| `provider` | 1 to 32 characters: a lower-case letter, then lower-case letters, digits, `_` or `-` (for example `openai`, `aws-bedrock`) | As given |
| `region` | A lower-case region code such as `us-east-1`, `eu-west-1`, `westeurope` | As given |

A value that does not meet these rules is left out, without an error.

On guarded calls, pass the destination to the wrapper. The span records the destination as `attempted` when the call is checked, and as `dispatched` when `invoke` is called. A call that is stopped or held stays `attempted`.

```python
from cloudbyte_tracer import RuntimeGuard, init

tracer = init()
guard = RuntimeGuard(tracer)

with tracer.span("post_update", kind="agent"):
    guard.run(
        "post_to_status_page",
        "egress",
        {"message": "All systems operational"},
        lambda payload: {"status": 200},
        source="system",
        destination={"url": "https://status.example.com/api/v1/incidents", "provider": "statuspage"},
    )

guard.close()
tracer.shutdown()
```

```js
import { init, RuntimeGuard } from 'cloudbyte-tracer';

const tracer = init();
const guard = new RuntimeGuard(tracer);

await tracer.withSpan('post_update', { kind: 'agent' }, () =>
  guard.run(
    'post_to_status_page',
    {
      action: 'egress',
      input: { message: 'All systems operational' },
      source: 'system',
      destination: { url: 'https://status.example.com/api/v1/incidents', provider: 'statuspage' },
    },
    async () => ({ status: 200 }),
  ),
);

guard.close();
await tracer.shutdown();
```

Make the real request inside `invoke`, to the destination you passed. If the request follows redirects, the destination reflects only the first URL; trace the follow-up request separately if the final host matters.

## Destination allowlist

Give the guard the exact hostnames your agent may send to with `approved_destinations` (Python) or `approvedDestinations` (Node):

```python
from cloudbyte_tracer import RuntimeGuard, init

tracer = init()
guard = RuntimeGuard(tracer, approved_destinations=["api.openai.com", "status.example.com"])
guard.close()
tracer.shutdown()
```

```js
import { init, RuntimeGuard } from 'cloudbyte-tracer';

const tracer = init();
const guard = new RuntimeGuard(tracer, {
  approvedDestinations: ['api.openai.com', 'status.example.com'],
});
guard.close();
await tracer.shutdown();
```

With an allowlist:

- Every `egress` call, and every other wrapped call that names a destination, is checked.
- A host not on the list (or a destination whose URL gives no reportable host, or an `egress` call with no destination at all) counts as **not approved**. It follows the policy's `egress` setting whatever the call's action: in Observe it is recorded as `would_ask`/`would_block`; in Enforce it is held for approval or stopped. Approval requests include the signal `destination_not_approved`.
- When the action's own setting is stricter than the egress decision, the stricter one applies.

Without an allowlist, destinations are recorded but not checked, exactly as in 0.2.0.

Allowlist rules:

- Entries are exact hostnames: `api.example.com`. There are no wildcards; list each subdomain.
- Entries with a scheme, port, path, wildcard or IP address are ignored, with one warning: `N approved destination entries were ignored: use plain hostnames such as api.example.com, with no scheme, port or wildcard`.
- A single string counts as one hostname.
- A value that is not a list (a dict or bytes in Python; a number or plain object in Node) approves nothing and prints `approved destinations must be a list of hostnames; no destination is approved`. Under Enforce, every checked call is then held or stopped.
- Matching is case-insensitive and ignores a trailing dot.

## Server support

CloudByte's hosted service supports this metadata. If you run your own CloudByte server, it must include the Agent Security release that introduced the runtime policy endpoint and security metadata before you enable these helpers; older servers store `cloudbyte.security.v1` as an ordinary attribute.
