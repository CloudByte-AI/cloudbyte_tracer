# cloudbyte-tracer documentation

`cloudbyte-tracer` sends your AI agent's runs to CloudByte Agent Observability: every model call, tool call and retrieval as a step in a tree, with inputs, outputs, token usage, timing and errors. It is available for Python and Node.js, with the same features in both.

**Current version: 0.3.0** ([changelog](changelog.md)). Pages and sections that need 0.3.0 say so.

## Start here

1. [Installation](installation.md): install the package and the integrations you need, and set up your agent key.
2. [Getting started](getting-started.md): trace your first run in five minutes.
3. [Concepts](concepts.md): agents, runs, spans, kinds, and how sending works.

## Guides

| Page | What it covers |
| --- | --- |
| [Manual tracing](manual-tracing.md) | Open spans, nest them, decorate functions, record output, usage, status and errors, propagate context across tasks and threads. |
| [Auto-capture](auto-capture.md) | Record OpenAI, Anthropic and LangChain/LangGraph calls without changing them. |
| [Configuration](configuration.md) | Environment variables, every option with its default, and limits. |
| [Delivery and shutdown](delivery-and-shutdown.md) | How spans are sent, retries, flushing, process exit, serverless and batch jobs. |
| [Privacy and redaction](privacy-and-redaction.md) | What leaves your application, turning content off, and masking content with a `redact` hook. |
| [Runtime guard](runtime-guard.md) | 0.3.0. Check model and tool calls against the agent's policy before they run: observe, ask for approval, or block. |
| [Agent security metadata](agent-security.md) | 0.3.0. Pseudonymous end-user and session fingerprints, configuration, framework versions and call destinations. |
| [Troubleshooting](troubleshooting.md) | Missing runs or steps, auto-capture problems, and every SDK message explained. |

## Integrations

| Page | What it covers |
| --- | --- |
| [OpenAI](integrations/openai.md) | Sync and async clients, streaming, manual tracing without auto-capture, guarded calls. |
| [Anthropic](integrations/anthropic.md) | Messages, streaming, manual tracing without auto-capture. |
| [LangChain and LangGraph](integrations/langchain-langgraph.md) | Chains, agents and graphs under one run. |
| [Web servers](integrations/web-servers.md) | FastAPI, Flask (and Gunicorn), Express. |
| [Serverless functions, queue workers and batch jobs](integrations/serverless-and-jobs.md) | AWS Lambda, Celery, multiprocessing, cron jobs. |
| [Your own OpenTelemetry provider](integrations/opentelemetry.md) | Sending the same spans to CloudByte and your existing tracing backend. |

## Reference

| Page | What it covers |
| --- | --- |
| [Python API](reference/python-api.md) | Every public function, class, method and option of `cloudbyte_tracer`. |
| [Node.js API](reference/node-api.md) | Every export of `cloudbyte-tracer`, with TypeScript signatures. |
| [Span attributes](reference/span-attributes.md) | Attribute names the SDK and CloudByte give a meaning to. |
| [HTTP API](reference/http-api.md) | The ingest and policy endpoints, for clients without an SDK. |
| [Changelog](changelog.md) | Versions, features by version, runtime and server compatibility. |

## At a glance

```python
from cloudbyte_tracer import init

tracer = init(auto_capture=True)  # reads CLOUDBYTE_AGENT_KEY

with tracer.span("answer_question", kind="agent", input={"question": "What is 2 + 2?"}) as run:
    with tracer.span("calculator", kind="tool", input={"expression": "2 + 2"}) as step:
        step.set_output(4)
    run.set_output("4")

tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init(); // reads CLOUDBYTE_AGENT_KEY

await tracer.withSpan('answer_question', { kind: 'agent', input: { question: 'What is 2 + 2?' } }, async (run) => {
  await tracer.withSpan('calculator', { kind: 'tool', input: { expression: '2 + 2' } }, (step) => step.setOutput(4));
  run.setOutput('4');
});

await tracer.shutdown();
```

## Support

- Security issues: see [SECURITY.md](../SECURITY.md).
- Contributing, tests and releases: see [CONTRIBUTING.md](../CONTRIBUTING.md).
