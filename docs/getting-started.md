# Getting started

This guide takes you from nothing to a traced agent run in CloudByte in about five minutes. It uses manual tracing, which needs no extra dependencies. Once it works, add [auto-capture](auto-capture.md) to record your model calls automatically.

## Before you begin

- A cloudbyte.ai account in an organisation with Agent Observability enabled.
- An agent created in **Agent Observability**, and its key (`cbagt_...`).
- Python 3.10+ or Node.js 20+.

## 1. Install

```sh
pip install cloudbyte-tracer
```

```sh
npm install cloudbyte-tracer
```

## 2. Set your agent key

Expose the key to your process as `CLOUDBYTE_AGENT_KEY`. Replace the placeholder with your key, and keep the real key out of source control.

```sh
export CLOUDBYTE_AGENT_KEY=cbagt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

```powershell
$env:CLOUDBYTE_AGENT_KEY = "cbagt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
```

`init()` reads this variable. You can also pass the key in code (`init(api_key=...)` in Python, `init({ apiKey })` in Node), for example after loading it from a secret manager.

## 3. Trace a run

Each run is one **root span** of kind `agent`. Steps are spans opened inside it.

### Python

Save as `agent.py`:

```python
from cloudbyte_tracer import init

tracer = init(service_name="support-agent")


def answer(question: str) -> str:
    with tracer.span("handle_question", kind="agent", input={"question": question}) as run:
        with tracer.span("search_docs", kind="retrieval", input={"query": question}) as search:
            docs = ["Refunds are processed within 5 days."]
            search.set_output(docs)

        with tracer.span("draft_answer", kind="llm", model="gpt-4o-mini") as llm:
            reply = f"Based on our policy: {docs[0]}"
            llm.set_output(reply)
            llm.set_usage(input_tokens=42, output_tokens=12)

        run.set_output(reply)
        return reply


print(answer("How long do refunds take?"))
tracer.shutdown()  # send everything still queued before the process exits
```

```sh
python agent.py
```

### Node.js

Save as `agent.mjs`:

```js
import { init } from 'cloudbyte-tracer';

const tracer = init({ serviceName: 'support-agent' });

async function answer(question) {
  return tracer.withSpan('handle_question', { kind: 'agent', input: { question } }, async (run) => {
    const docs = await tracer.withSpan(
      'search_docs',
      { kind: 'retrieval', input: { query: question } },
      async (search) => {
        const found = ['Refunds are processed within 5 days.'];
        search.setOutput(found);
        return found;
      },
    );

    const reply = await tracer.withSpan(
      'draft_answer',
      { kind: 'llm', model: 'gpt-4o-mini' },
      async (llm) => {
        const text = `Based on our policy: ${docs[0]}`;
        llm.setOutput(text);
        llm.setUsage({ input_tokens: 42, output_tokens: 12 });
        return text;
      },
    );

    run.setOutput(reply);
    return reply;
  });
}

console.log(await answer('How long do refunds take?'));
await tracer.shutdown(); // send everything still queued before the process exits
```

```sh
node agent.mjs
```

## 4. See the run in CloudByte

Open your agent in **Agent Observability**. The run `handle_question` appears with its two steps, the model name, token usage, inputs and outputs. The root's start copy is sent as soon as the run begins, so a long run shows as *running* until it finishes.

If nothing appears, look at stderr for lines starting with `cloudbyte_tracer:` and see [Troubleshooting](troubleshooting.md).

## 5. Next steps

- Record OpenAI, Anthropic or LangChain/LangGraph calls without wrapping them yourself: [Auto-capture](auto-capture.md).
- Decorate functions, propagate context into threads and record errors: [Manual tracing](manual-tracing.md).
- Keep prompts or personal data out of CloudByte: [Privacy and redaction](privacy-and-redaction.md).
- Running in AWS Lambda, a web server or a batch job: [Delivery and shutdown](delivery-and-shutdown.md) and the [integration guides](README.md#integrations).
- Every option and environment variable: [Configuration](configuration.md).

## Running without sending

To run instrumented code without sending anything (in unit tests or CI, say), set `CLOUDBYTE_DISABLED=true`. Every tracing call still works and returns normally; nothing is queued or sent.

```sh
CLOUDBYTE_DISABLED=true python agent.py
```

The repository's [`examples/`](../examples) folder has runnable manual, OpenAI, Anthropic and LangGraph examples for both languages. Their provider responses are mocked, so they need no provider key.
