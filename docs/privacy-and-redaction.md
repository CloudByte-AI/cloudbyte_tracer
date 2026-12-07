# Privacy and redaction

Span **content** (the `input` and `output` of each span: prompts, messages, tool arguments, documents, responses) is captured by default, because it is what makes a run useful to debug. This page explains how to keep sensitive content out of CloudByte, from removing all of it to masking individual values.

- [What leaves your application](#what-leaves-your-application)
- [Turn content capture off](#turn-content-capture-off)
- [Redact content before it is sent](#redact-content-before-it-is-sent)
- [What redaction does not cover](#what-redaction-does-not-cover)
- [Server-side controls](#server-side-controls)
- [Data handling by the SDK](#data-handling-by-the-sdk)

## What leaves your application

| Data | Sent when content capture is on | Sent when content capture is off | Passed to `redact` |
| --- | --- | --- | --- |
| `input`, `output` | Yes | **No** | Yes |
| String attribute values | Yes | Yes | Yes |
| Number and boolean attributes | Yes | Yes | No |
| Span name, kind, timestamps, status | Yes | Yes | No |
| Model name, token usage | Yes | Yes | No |
| Error type and message | Yes | Yes | No |
| Trace and span IDs | Yes | Yes | No |
| Guard and security metadata (0.3.0) | Yes | Yes | No |

## Turn content capture off

Choose one:

| Scope | Python | Node |
| --- | --- | --- |
| Whole process, from outside | `CLOUDBYTE_CAPTURE_CONTENT=false` | `CLOUDBYTE_CAPTURE_CONTENT=false` |
| One tracer | `init(capture_content=False)` | `init({ captureContent: false })` |

```python
from cloudbyte_tracer import init

tracer = init(capture_content=False)

with tracer.span("chat", kind="llm", model="gpt-4o-mini", input="my secret prompt") as span:
    span.set_output("a private answer")  # ignored: neither input nor output is sent
    span.set_usage(input_tokens=5, output_tokens=4)  # still sent

tracer.shutdown()
```

With capture off:

- `input` given to a span is discarded when the span is created, and `set_output` / `setOutput` does nothing.
- Auto-capture instrumentations are configured to hide inputs, outputs, invocation parameters and tool definitions (and, in Python, retrieval documents), so that content does not enter OpenTelemetry memory either.
- Runs still show their structure, timing, models, token usage, status and errors.

## Redact content before it is sent

A `redact` hook lets you keep content but mask parts of it. The SDK calls it for every input, output and string attribute value, on your application's thread, just before a span copy is queued.

| Parameter | Python | Node | Meaning |
| --- | --- | --- | --- |
| `value` | any | `unknown` | The original value: the object you passed as input or output, or an attribute string. |
| `field` | `str` | `string` | `"input"`, `"output"` or `"attributes.<key>"`, for example `"attributes.customer_email"`. |
| `span` | `dict` | `Readonly<WireSpan>` | The span copy being sent (name, kind, IDs, timestamps and so on). Read it; do not modify it. |
| return value | any | `unknown` | What to send instead. |

Rules:

- Return the value unchanged to keep it, or a replacement to send instead.
- Return `None` (Python) or `null` / `undefined` (Node) to drop the field.
- If the hook raises, the field is dropped. There is no fallback to the unredacted value.
- The hook runs once per copy. A root span's `input` is in both its start and end copies, so the hook sees it twice. Keep it fast and free of side effects.
- When content capture is off, `input` and `output` are dropped before the hook is called.

### Example: mask e-mail addresses everywhere

```python
import re

from cloudbyte_tracer import init

EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")


def mask(value):
    if isinstance(value, str):
        return EMAIL.sub("[email]", value)
    if isinstance(value, dict):
        return {key: mask(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [mask(item) for item in value]
    return value


def redact(value, field, span):
    return mask(value)


tracer = init(redact=redact)

with tracer.span("support_ticket", kind="agent", input={"from": "ana@example.com", "text": "Reset my password"}) as run:
    run.set_attribute("customer_email", "ana@example.com")
    run.set_output("Sent a reset link to ana@example.com")

tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

const mask = (value) => {
  if (typeof value === 'string') return value.replace(EMAIL, '[email]');
  if (Array.isArray(value)) return value.map(mask);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mask(item)]));
  return value;
};

const tracer = init({ redact: (value) => mask(value) });

await tracer.withSpan(
  'support_ticket',
  { kind: 'agent', input: { from: 'ana@example.com', text: 'Reset my password' } },
  async (run) => {
    run.setAttribute('customer_email', 'ana@example.com');
    run.setOutput('Sent a reset link to ana@example.com');
  },
);

await tracer.shutdown();
```

### Example: keep outputs, drop inputs of one kind of step

```python
from cloudbyte_tracer import init


def redact(value, field, span):
    if field == "input" and span["kind"] == "tool" and span["name"] == "lookup_customer":
        return None  # drop the input of this tool entirely
    return value


tracer = init(redact=redact)

with tracer.span("lookup_customer", kind="tool", input={"ssn": "000-00-0000"}) as step:
    step.set_output({"found": True})

tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init({
  redact: (value, field, span) =>
    field === 'input' && span.kind === 'tool' && span.name === 'lookup_customer' ? undefined : value,
});

tracer.withSpan('lookup_customer', { kind: 'tool', input: { ssn: '000-00-0000' } }, (step) =>
  step.setOutput({ found: true }),
);

await tracer.shutdown();
```

## What redaction does not cover

The hook sees content and string attributes only. These are sent as they are, so keep secrets and personal data out of them:

- span names and model names;
- error types and messages, including messages of exceptions that escape a span;
- number and boolean attributes;
- the `service.name` value you configure.

To attribute runs to end users or sessions without sending their identifiers, use the pseudonymous fingerprints of [`security_run_attributes`](agent-security.md#run-attributes) (0.3.0) instead of raw IDs.

With auto-capture and content capture on, raw content exists briefly in OpenTelemetry span objects in memory before the hook runs. If that matters, turn content capture off, which also turns on the instrumentations' own hiding.

## Server-side controls

CloudByte has its own settings, configured per organisation and agent in the web app. They apply after content has left your application:

- **Store content** decides whether CloudByte stores the content it receives. Turning it off does not stop the SDK from sending content; use `capture_content` for that.
- **Content retention** and **run retention** (default 90 days) decide how long content and runs are kept. Spans older than the run retention are rejected.
- **Agent Security** scans received content for secrets and personal data and masks findings according to the agent's security policy before storing it.

## Data handling by the SDK

- Spans are held only in memory, in a bounded queue, until they are sent.
- Spans are sent only to `{base_url}/v1/agent-spans`. The [runtime guard](runtime-guard.md), if you use it, also reads `{base_url}/v1/agent-runtime-policy`. Nothing else is contacted: no update checks, no usage telemetry.
- HTTP redirects are never followed, so your agent key is never sent to another host.
- The SDK's stderr messages never include content, keys or server response bodies.
- Use placeholders such as `cbagt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx` in documentation and tests; never commit a real key or captured customer data.
