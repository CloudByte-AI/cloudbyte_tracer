# Auto-capture

Auto-capture records calls made through supported AI libraries without wrapping them yourself: each model call becomes an `llm` span with its messages, model name and token usage, and each LangChain/LangGraph step becomes a span in the same run.

It uses the open-source [OpenInference](https://github.com/Arize-ai/openinference) instrumentations on top of OpenTelemetry, and sends through the SDK's own queue to CloudByte. It does not use an OTLP endpoint and does not touch your application's global OpenTelemetry setup.

| Integration name | Python library | Node library |
| --- | --- | --- |
| `openai` | `openai` (sync, async, streaming) | `openai` |
| `anthropic` | `anthropic` (sync, async, streaming) | `@anthropic-ai/sdk` |
| `langchain` | `langchain-core`, LangGraph | `@langchain/core`, `@langchain/langgraph` |

Auto-capture records calls; it never blocks or changes them. To check calls before they run, use the [runtime guard](runtime-guard.md).

## Python

1. Install the extra for each library you use, and the library itself:

   ```sh
   pip install "cloudbyte-tracer[openai,langchain]" openai langgraph
   ```

2. Enable the integrations when you create the tracer, before your application makes calls:

```python
from openai import OpenAI

from cloudbyte_tracer import init

tracer = init(auto_capture=["openai"])
client = OpenAI()  # reads OPENAI_API_KEY

with tracer.span("answer_question", kind="agent", input={"question": "What is 2 + 2?"}) as run:
    completion = client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": "What is 2 + 2?"}],
    )
    run.set_output(completion.choices[0].message.content)

tracer.shutdown()
```

The run contains the `answer_question` root and, inside it, an `llm` span with the request messages, the response, the model and the token counts.

`auto_capture` accepts:

| Value | Effect |
| --- | --- |
| `["openai", "anthropic", "langchain"]` (any subset) | Instruments the named integrations. A named integration whose packages are missing prints `integration unavailable: <name>`. |
| `True` | Instruments every integration whose packages are installed, silently skipping the rest. |
| `None` or `False` (default) | No auto-capture. |

## Node.js

1. Install the SDK, the OpenTelemetry peers and the instrumentation for each library:

   ```sh
   npm install cloudbyte-tracer openai \
     @opentelemetry/api @opentelemetry/sdk-trace-base @opentelemetry/context-async-hooks \
     @arizeai/openinference-instrumentation-openai
   ```

2. Enable the integrations, and pass the module objects your application imports:

```js
import OpenAI from 'openai';
import { init } from 'cloudbyte-tracer';

const tracer = init({ autoCapture: ['openai'], modules: { openai: OpenAI } });
const client = new OpenAI(); // reads OPENAI_API_KEY

await tracer.withSpan(
  'answer_question',
  { kind: 'agent', input: { question: 'What is 2 + 2?' } },
  async (run) => {
    const completion = await client.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'What is 2 + 2?' }],
    });
    run.setOutput(completion.choices[0].message.content);
  },
);

await tracer.shutdown();
```

### Why `modules` is needed

In an ES module application, `import OpenAI from 'openai'` can load a different instance of the library from the one the SDK would find with `require()`. Patching the wrong instance records nothing. Pass the exact objects you import:

| Integration | `modules` key | Value to pass |
| --- | --- | --- |
| `openai` | `openai` | The default export of `openai` |
| `anthropic` | `anthropic` | The default export of `@anthropic-ai/sdk` |
| `langchain` | `langchain` | The namespace of `@langchain/core/callbacks/manager` (`import * as callbacks from '@langchain/core/callbacks/manager'`) |

CommonJS applications (`require`) can omit `modules`; the SDK resolves the libraries itself.

`autoCapture` accepts a list of names or `true`, with the same meaning as in Python.

## Combining auto-capture with manual spans

Open a manual `agent` span for each request or job, and let auto-capture record the calls inside it. Manual spans and auto-captured spans share one OpenTelemetry context, so they nest in either direction: a model call made inside your manual span becomes its child, and a manual span opened inside a LangGraph node becomes a child of that node.

Without a manual root, each top-level library call becomes its own run, whose root is the `llm` span (or, for LangChain, the outermost chain, recorded as `agent`).

With auto-capture on, span IDs come from OpenTelemetry; see [Span IDs](manual-tracing.md#span-ids).

## Streaming

Streamed responses are recorded when the stream finishes. Always consume a stream to the end or close it; a stream abandoned halfway leaves its span open, and it is never sent.

```python
from openai import OpenAI

from cloudbyte_tracer import init

tracer = init(auto_capture=["openai"])
client = OpenAI()

with tracer.span("stream_answer", kind="agent"):
    stream = client.chat.completions.create(
        model="gpt-4o-mini",
        messages=[{"role": "user", "content": "Count to three."}],
        stream=True,
        stream_options={"include_usage": True},
    )
    for chunk in stream:
        if chunk.choices and chunk.choices[0].delta.content:
            print(chunk.choices[0].delta.content, end="")
    print()

tracer.shutdown()
```

With OpenAI, pass `stream_options={"include_usage": True}` to get token counts for streamed responses.

## What is recorded

Auto-captured OpenInference spans are converted to CloudByte spans:

| OpenInference | CloudByte |
| --- | --- |
| Span kind `LLM` | `llm` |
| `TOOL` | `tool` |
| `RETRIEVER`, `RERANKER` | `retrieval` |
| `AGENT` | `agent` |
| `CHAIN` with no parent | `agent` |
| `CHAIN` with a parent, and any other kind | `custom` |
| `llm.model_name` | `model` |
| `llm.token_count.prompt`, `.completion`, `.prompt_details.cache_read`, `.prompt_details.cache_write` | `usage.input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens` |
| `llm.input_messages.*` / `llm.output_messages.*` | `input` / `output` as a list of `{role, content}` messages |
| `input.value` / `output.value` (when there are no messages) | `input` / `output`, parsed as JSON when possible |
| An `exception` event, or status `ERROR` | `status: "error"` and `error: {type, message}` |
| Other attributes | `attributes` |

Content-bearing attribute namespaces are never copied into `attributes`, so prompts and documents are only ever sent as `input`/`output`, where your content settings and redaction apply: `input.*`, `output.*`, `llm.input_messages.*`, `llm.output_messages.*`, `llm.tools.*`, `llm.token_count.*`, `retrieval.documents.*`, `embedding.*`, `llm.invocation_parameters`, `tool.parameters`, `llm.function_call`, `llm.prompt_template.*`, `gen_ai.input.*`, `gen_ai.output.*`, `gen_ai.prompt*`, `gen_ai.completion*`.

When content capture is off, the instrumentations are also told to hide inputs, outputs, invocation parameters and tool definitions, so that content does not even enter OpenTelemetry memory (Python also hides retrieval documents). See [Privacy and redaction](privacy-and-redaction.md).

## Coexisting with other OpenTelemetry users

- By default the SDK uses a **private** `TracerProvider`. It never registers it globally, so your own OpenTelemetry tracing, and any exporter you use, are unaffected.
- **Node** needs an OpenTelemetry context manager. If your application has already registered one, the SDK uses it; otherwise it registers an `AsyncLocalStorageContextManager`. It leaves that manager in place at shutdown, because other code may rely on it.
- To send the same spans to CloudByte and to your own backend, attach the SDK to your provider with `tracer_provider` / `tracerProvider`. See [OpenTelemetry](integrations/opentelemetry.md).
- If another tool has already instrumented a library (another OpenInference setup, for example), the SDK skips that library and prints `integration already instrumented; skipping <name>`. Choose one owner per library.

## One auto-capture tracer per process

Instrumentation patches shared library modules, so only one tracer per process can own auto-capture. Creating a second tracer with auto-capture while the first is active prints `auto-capture unavailable: another tracer in this process already owns it; this tracer traces manually only` (up to 0.3.0: `auto-capture unavailable; check optional dependencies`), and the second tracer does manual tracing only. Calling `init()` again is safe: it shuts the previous default tracer down, which releases auto-capture, before creating the new one.

At shutdown, the SDK removes its instrumentation and shuts down its private provider.

## Framework notes

- **LangChain and LangGraph**: OpenInference records LangChain runs through callbacks, which do not activate OpenTelemetry context. The SDK bridges the two so that model calls made directly inside a LangGraph node (for example, with the OpenAI client) nest under that node. See [LangChain and LangGraph](integrations/langchain-langgraph.md).
- **Version ranges**: the Node bridge for LangChain depends on internal details of `@langchain/core` and the OpenInference instrumentation. The peer dependency ranges in `package.json` are the tested ones; test before moving outside them.
- **Browsers**: not supported. The SDK runs on Node.js only.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| No model spans at all | Check that the extra (Python) or the peer packages (Node) are installed, the integration is listed in `auto_capture`, and, in Node ESM, that you passed `modules`. |
| `integration unavailable: openai` | The instrumentation package or the library is missing. Install the extra / peers. |
| `auto-capture unavailable; check optional dependencies` | OpenTelemetry packages are missing. (Up to 0.3.0, also printed when another tracer in this process already owned auto-capture.) |
| `auto-capture unavailable: another tracer in this process already owns it; ...` | Create one auto-capture tracer and share it. |
| Model spans appear as separate runs | They were made outside any manual span. Open an `agent` span around the request. |
| Streamed calls missing | Consume or close the stream. |

More in [Troubleshooting](troubleshooting.md).
