# Anthropic

Record calls made with the official Anthropic SDK: Messages API calls (sync, async and streaming), with messages, model and token usage, including prompt-cache reads and writes.

## Python

```sh
pip install "cloudbyte-tracer[anthropic]" anthropic
```

```python
from anthropic import Anthropic

from cloudbyte_tracer import init

tracer = init(auto_capture=["anthropic"])
client = Anthropic()  # reads ANTHROPIC_API_KEY

with tracer.span("summarise_ticket", kind="agent") as run:
    message = client.messages.create(
        model="claude-sonnet-4-5",
        max_tokens=256,
        system="Summarise support tickets in one sentence.",
        messages=[{"role": "user", "content": "My order arrived damaged and I want a replacement."}],
    )
    summary = message.content[0].text
    run.set_output(summary)
    print(summary)

tracer.shutdown()
```

### Streaming

```python
from anthropic import Anthropic

from cloudbyte_tracer import init

tracer = init(auto_capture=["anthropic"])
client = Anthropic()

with tracer.span("stream_reply", kind="agent"):
    with client.messages.stream(
        model="claude-sonnet-4-5",
        max_tokens=256,
        messages=[{"role": "user", "content": "Say hello."}],
    ) as stream:
        for text in stream.text_stream:
            print(text, end="")
    print()

tracer.shutdown()
```

Leave the `with` block (or read the stream to the end) so the span ends.

## Node.js

```sh
npm install cloudbyte-tracer @anthropic-ai/sdk \
  @opentelemetry/api @opentelemetry/sdk-trace-base @opentelemetry/context-async-hooks \
  @arizeai/openinference-instrumentation-anthropic
```

```js
import Anthropic from '@anthropic-ai/sdk';
import { init } from 'cloudbyte-tracer';

const tracer = init({ autoCapture: ['anthropic'], modules: { anthropic: Anthropic } });
const client = new Anthropic(); // reads ANTHROPIC_API_KEY

await tracer.withSpan('summarise_ticket', { kind: 'agent' }, async (run) => {
  const message = await client.messages.create({
    model: 'claude-sonnet-4-5',
    max_tokens: 256,
    system: 'Summarise support tickets in one sentence.',
    messages: [{ role: 'user', content: 'My order arrived damaged and I want a replacement.' }],
  });
  const summary = message.content[0].text;
  run.setOutput(summary);
  console.log(summary);
});

await tracer.shutdown();
```

## Without auto-capture

Map Anthropic's usage fields to CloudByte's:

| Anthropic `usage` | CloudByte `usage` |
| --- | --- |
| `input_tokens` | `input_tokens` |
| `output_tokens` | `output_tokens` |
| `cache_read_input_tokens` | `cache_read_tokens` |
| `cache_creation_input_tokens` | `cache_write_tokens` |

```python
from anthropic import Anthropic

from cloudbyte_tracer import init

tracer = init()
client = Anthropic()
messages = [{"role": "user", "content": "What is 2 + 2?"}]

with tracer.span("ask", kind="agent"):
    with tracer.span("messages.create", kind="llm", model="claude-sonnet-4-5", input=messages) as llm:
        message = client.messages.create(model="claude-sonnet-4-5", max_tokens=64, messages=messages)
        llm.set_output([block.model_dump() for block in message.content])
        llm.set_usage(
            input_tokens=message.usage.input_tokens,
            output_tokens=message.usage.output_tokens,
            cache_read_tokens=message.usage.cache_read_input_tokens,
            cache_write_tokens=message.usage.cache_creation_input_tokens,
        )

tracer.shutdown()
```

`set_usage` ignores `None` values, so the cache fields can be passed even when Anthropic omits them.

```js
import Anthropic from '@anthropic-ai/sdk';
import { init } from 'cloudbyte-tracer';

const tracer = init();
const client = new Anthropic();
const messages = [{ role: 'user', content: 'What is 2 + 2?' }];

await tracer.withSpan('ask', { kind: 'agent' }, () =>
  tracer.withSpan(
    'messages.create',
    { kind: 'llm', model: 'claude-sonnet-4-5', input: messages },
    async (llm) => {
      const message = await client.messages.create({
        model: 'claude-sonnet-4-5',
        max_tokens: 64,
        messages,
      });
      llm.setOutput(message.content);
      llm.setUsage({
        input_tokens: message.usage.input_tokens,
        output_tokens: message.usage.output_tokens,
        cache_read_tokens: message.usage.cache_read_input_tokens ?? undefined,
        cache_write_tokens: message.usage.cache_creation_input_tokens ?? undefined,
      });
    },
  ),
);

await tracer.shutdown();
```
