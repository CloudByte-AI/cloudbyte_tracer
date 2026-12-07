# OpenAI

Record calls made with the official OpenAI SDK: chat completions (sync, async and streaming), with messages, model and token usage.

## Python

```sh
pip install "cloudbyte-tracer[openai]" openai
```

```python
from openai import OpenAI

from cloudbyte_tracer import init

tracer = init(auto_capture=["openai"])
client = OpenAI()  # reads OPENAI_API_KEY


def ask(question: str) -> str:
    with tracer.span("ask", kind="agent", input={"question": question}) as run:
        completion = client.chat.completions.create(
            model="gpt-4o-mini",
            messages=[
                {"role": "system", "content": "Answer in one sentence."},
                {"role": "user", "content": question},
            ],
        )
        answer = completion.choices[0].message.content
        run.set_output(answer)
        return answer


print(ask("What is the capital of France?"))
tracer.shutdown()
```

### Async client

```python
import asyncio

from openai import AsyncOpenAI

from cloudbyte_tracer import init

tracer = init(auto_capture=["openai"])
client = AsyncOpenAI()


async def main() -> None:
    with tracer.span("ask_async", kind="agent"):
        answers = await asyncio.gather(*[
            client.chat.completions.create(model="gpt-4o-mini", messages=[{"role": "user", "content": q}])
            for q in ("Name a colour.", "Name a fruit.")
        ])
        print([a.choices[0].message.content for a in answers])


asyncio.run(main())
tracer.shutdown()
```

Concurrent calls each get their own `llm` span under `ask_async`.

### Streaming

Consume the whole stream (or close it) so the span ends, and ask OpenAI for usage on streams:

```python
from openai import OpenAI

from cloudbyte_tracer import init

tracer = init(auto_capture=["openai"])
client = OpenAI()

with tracer.span("stream", kind="agent"):
    with client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": "Say hello."}],
        stream=True,
        stream_options={"include_usage": True},
    ) as stream:
        text = "".join(chunk.choices[0].delta.content or "" for chunk in stream if chunk.choices)
    print(text)

tracer.shutdown()
```

## Node.js

```sh
npm install cloudbyte-tracer openai \
  @opentelemetry/api @opentelemetry/sdk-trace-base @opentelemetry/context-async-hooks \
  @arizeai/openinference-instrumentation-openai
```

```js
import OpenAI from 'openai';
import { init } from 'cloudbyte-tracer';

const tracer = init({ autoCapture: ['openai'], modules: { openai: OpenAI } });
const client = new OpenAI(); // reads OPENAI_API_KEY

const answer = await tracer.withSpan(
  'ask',
  { kind: 'agent', input: { question: 'What is the capital of France?' } },
  async (run) => {
    const completion = await client.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: 'Answer in one sentence.' },
        { role: 'user', content: 'What is the capital of France?' },
      ],
    });
    const text = completion.choices[0].message.content;
    run.setOutput(text);
    return text;
  },
);
console.log(answer);

await tracer.shutdown();
```

Pass `modules: { openai: OpenAI }` when your application uses `import`; see [Auto-capture](../auto-capture.md#why-modules-is-needed).

## Without auto-capture

If you cannot install the OpenTelemetry packages, record the call manually. Map OpenAI's usage fields to CloudByte's:

| OpenAI `usage` | CloudByte `usage` |
| --- | --- |
| `prompt_tokens` | `input_tokens` |
| `completion_tokens` | `output_tokens` |
| `prompt_tokens_details.cached_tokens` | `cache_read_tokens` |

```python
from openai import OpenAI

from cloudbyte_tracer import init

tracer = init()
client = OpenAI()
messages = [{"role": "user", "content": "What is 2 + 2?"}]

with tracer.span("ask", kind="agent"):
    with tracer.span("chat.completions", kind="llm", model="gpt-4o-mini", input=messages) as llm:
        completion = client.chat.completions.create(model="gpt-4o-mini", messages=messages)
        llm.set_output(completion.choices[0].message.model_dump())
        usage = completion.usage
        llm.set_usage(input_tokens=usage.prompt_tokens, output_tokens=usage.completion_tokens)

tracer.shutdown()
```

```js
import OpenAI from 'openai';
import { init } from 'cloudbyte-tracer';

const tracer = init();
const client = new OpenAI();
const messages = [{ role: 'user', content: 'What is 2 + 2?' }];

await tracer.withSpan('ask', { kind: 'agent' }, () =>
  tracer.withSpan('chat.completions', { kind: 'llm', model: 'gpt-4o-mini', input: messages }, async (llm) => {
    const completion = await client.chat.completions.create({ model: 'gpt-4o-mini', messages });
    llm.setOutput(completion.choices[0].message);
    llm.setUsage({
      input_tokens: completion.usage?.prompt_tokens,
      output_tokens: completion.usage?.completion_tokens,
    });
  }),
);

await tracer.shutdown();
```

## Guarding OpenAI calls

To check a call against your agent's runtime policy before it is sent, wrap it with the [runtime guard](../runtime-guard.md) (0.3.0). Auto-capture still records the call inside the guard's span.
