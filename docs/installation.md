# Installation

`cloudbyte-tracer` is published as one package name on both registries:

| Language | Registry | Package | Import |
| --- | --- | --- | --- |
| Python | PyPI | `cloudbyte-tracer` | `import cloudbyte_tracer` |
| Node.js | npm | `cloudbyte-tracer` | `import { init } from 'cloudbyte-tracer'` |

The current release is **0.3.0**. See the [changelog](changelog.md) for what each version added.

## Requirements

| | Python | Node.js |
| --- | --- | --- |
| Runtime | Python 3.10 to 3.14 (CPython) | Node.js 20, 22 or 24 |
| Core dependencies | None (standard library only) | None |
| Module formats | n/a | ESM (`import`) and CommonJS (`require`) |
| Platforms | Any OS | Any OS. Browsers, Deno, Bun and edge runtimes are not supported. |

The core SDK (manual tracing, the runtime guard and the security helpers) has no runtime dependencies. Auto-capture needs the optional packages below.

## Python

```sh
pip install cloudbyte-tracer
```

To record OpenAI, Anthropic or LangChain/LangGraph calls automatically, install the matching extra. Each extra pulls in the OpenTelemetry SDK and the OpenInference instrumentation for that library, but not the library itself.

| Extra | Installs | Use with |
| --- | --- | --- |
| `cloudbyte-tracer[openai]` | `opentelemetry-sdk`, `openinference-instrumentation`, `openinference-instrumentation-openai` | `openai` |
| `cloudbyte-tracer[anthropic]` | `opentelemetry-sdk`, `openinference-instrumentation`, `openinference-instrumentation-anthropic` | `anthropic` |
| `cloudbyte-tracer[langchain]` | `opentelemetry-sdk`, `openinference-instrumentation`, `openinference-instrumentation-langchain` | `langchain-core`, `langgraph` |
| `cloudbyte-tracer[all]` | All of the above | Any of them |

```sh
pip install "cloudbyte-tracer[openai]" openai
```

Version ranges of the extras (0.3.x): `opentelemetry-sdk>=1.45,<2`, `openinference-instrumentation>=0.1.83,<0.2`, `openinference-instrumentation-openai>=0.1.77,<0.2`, `openinference-instrumentation-anthropic>=3.3.9,<4`, `openinference-instrumentation-langchain>=0.1.90,<0.2`.

With Poetry or uv:

```sh
poetry add "cloudbyte-tracer[openai]"
uv add "cloudbyte-tracer[openai]"
```

## Node.js

```sh
npm install cloudbyte-tracer
```

Auto-capture in Node uses optional peer dependencies. Install the three OpenTelemetry packages and one OpenInference instrumentation per library you want recorded:

| Package | Needed for |
| --- | --- |
| `@opentelemetry/api` `^1.9.0` | Any auto-capture |
| `@opentelemetry/sdk-trace-base` `^2.0.0` | Any auto-capture |
| `@opentelemetry/context-async-hooks` `^2.0.0` | Any auto-capture |
| `@arizeai/openinference-instrumentation-openai` `^4.7.1` | `openai` |
| `@arizeai/openinference-instrumentation-anthropic` `^1.0.6` | `@anthropic-ai/sdk` |
| `@arizeai/openinference-instrumentation-langchain` `^4.2.4` | `@langchain/core`, `@langchain/langgraph` |

```sh
npm install cloudbyte-tracer openai \
  @opentelemetry/api @opentelemetry/sdk-trace-base @opentelemetry/context-async-hooks \
  @arizeai/openinference-instrumentation-openai
```

With pnpm or Yarn, use `pnpm add` or `yarn add` with the same package names.

TypeScript types ship with the package (`dist/index.d.ts` for ESM, `dist/index.d.cts` for CommonJS). No `@types` package is needed.

## Verify the installation

Python:

```python
import cloudbyte_tracer

print(cloudbyte_tracer.__version__)
```

Node.js:

```js
import { version } from 'cloudbyte-tracer';

console.log(version);
```

Both print the installed version, for example `0.3.0`. A Python package imported from a source checkout that was never installed reports `0+unknown`.

## Configure your agent key

1. In CloudByte, open **Agent Observability**, create an agent (or open an existing one) and copy its key.
2. Store the key in your secret manager and expose it to your application as `CLOUDBYTE_AGENT_KEY`.

For local development you can set it in your shell. Replace the placeholder with your key.

```sh
export CLOUDBYTE_AGENT_KEY=cbagt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

```powershell
$env:CLOUDBYTE_AGENT_KEY = "cbagt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
```

The SDK sends to `https://api.cloudbyte.ai` by default. Set `CLOUDBYTE_BASE_URL` only if your CloudByte server lives elsewhere, and give the origin only (for example `http://localhost:4242`), without `/v1/agent-spans`.

Next: [Getting started](getting-started.md).
