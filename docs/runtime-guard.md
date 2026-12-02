# Runtime guard

SDK 0.3.0 adds optional destination metadata and an application-owned destination allowlist. When the allowlist is set, any wrapped call that names a destination is checked against it, and an unlisted host follows the egress policy whatever the call's action. [Agent security metadata](agent-security.md)

RuntimeGuard 0.2.0 can check an explicitly wrapped model or tool call before invoking the supplied callback. The SDK begins in Observe mode. Set `enforce=True` in Python or `{ enforce: true }` in Node, and set the deployed agent's policy to Enforce to allow it to stop an action. Auto-capture continues to trace without intercepting calls.

At startup, call `guard.refresh()` in Python or `await guard.refresh()` in Node before taking traffic if enforcement must be immediately available. Reuse a guard for the life of its tracer. Background refresh runs about every 20 seconds with jitter, backs off after failure, and honours `Retry-After`. A transient network error, HTTP 408, 429, or 5xx lets the guard use the last valid policy for up to 30 seconds after its original expiry. A rejected key (401 or 403) clears the cache as soon as the refresh sees it. In enforcement, the guard stops a wrapped call with `policy_unavailable` when no usable policy exists. Call `guard.close()` with the tracer at shutdown.

Wrap related work in one tracer root span. Register sources with `guard.source()` and pass their returned evidence to the calls using that content. A wrapped call returns `value` and `evidence`; propagate the evidence to later calls that consume the result. Evidence from another run does not establish trust. Keep source labeling, action classification, and approval in application code. Use structured JSON arguments and have your callback make the downstream call using the supplied arguments.

| Python | Node | Use |
| --- | --- | --- |
| `guard.run(name, action, payload, invoke, parents=[evidence])` | `guard.runSync(name, {action, input, sources: [evidence]}, invoke)` | Synchronous calls. If policy requires human approval, the wrapper leaves the call unexecuted and raises `approval_required`. |
| `await guard.run_async(name, action, payload, invoke, parents=[evidence])` | `await guard.run(name, {action, input, sources: [evidence]}, invoke)` | Sync or async callbacks with an optional async approval. |

Actions are `model`, `egress`, `credential_read`, `configuration_write`, and `destructive_tool`. Model calls check recognized injection signals. Tool calls use the trust of their contributing inputs. Provide an `approve` callback only when an authenticated human is able to decide. An approval request contains a fresh ID and rule metadata. An approval releases the pending invocation once. Missing approval, denial, timeout, and cancellation leave the call unexecuted.

Use ordinary model message roles to identify user and system messages. The optional `system_prompt` or `systemPrompt` value is held in memory for leak detection and excluded from guard metadata. The guard also reports known jailbreak signals in wrapped model outputs where the application provides analyzable text or a supported response envelope. For streaming, the wrapper gates stream creation. Output classification requires observed text and the wrapper does not buffer a stream.

The SDK inspects the full supported model input within the validated snapshot. Both SDKs accept up to 256 KiB of combined UTF-8 string values and object keys, 8,192 JSON values, 24 levels below the root, and 512 entries per array or object. For an action set to Ask or Deny in Enforce, input outside these limits or unsupported JSON shapes raise `input_unavailable` before dispatch. In Observe or with the action set to Off, an unavailable snapshot allows the original call. Both SDKs normalize with NFKC and an explicit whitespace class and account for format and zero-width characters during signal detection.

An untrusted evidence object issued by the same guard affects calls in other local traces. A foreign trace cannot establish trust or add telemetry links. If an application moves data between processes, register its source again where it is consumed.

Telemetry settings still determine what leaves the application. Guard metadata carries fixed signal identifiers, source links, and decision states. It never contains the matched text or the registered system prompt. Coverage depends on which calls are wrapped and which source relationships the application supplies.
