# Using your own OpenTelemetry provider

By default, auto-capture runs on a private OpenTelemetry `TracerProvider` that only sends to CloudByte and never touches your global OpenTelemetry setup. If your application already has a provider and you want CloudByte to receive the spans it processes (so that, for example, the same model calls reach both CloudByte and your existing tracing backend), attach the SDK to that provider instead.

Attaching to a provider sends **every span that provider processes** to CloudByte, including spans from your other instrumentations (HTTP servers, databases, and so on). Prefer a dedicated provider for AI spans if you only want those in CloudByte.

When you pass a provider, the SDK uses OpenTelemetry for manual spans too, even without `auto_capture`.

## Python

Pass the provider as `tracer_provider`. The SDK adds its span processor to it:

```python
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import ConsoleSpanExporter, SimpleSpanProcessor

from cloudbyte_tracer import init

provider = TracerProvider()
provider.add_span_processor(SimpleSpanProcessor(ConsoleSpanExporter()))  # your existing exporter

tracer = init(auto_capture=["openai"], tracer_provider=provider)

with tracer.span("request", kind="agent"):
    pass  # spans go to CloudByte and to the console exporter

tracer.shutdown()  # disables only the SDK's processor
provider.shutdown()  # your application owns the provider
```

At `shutdown()`, the SDK disables its own processor and removes its instrumentation. It does not shut down a provider you passed in.

## Node.js

### OpenTelemetry JS 1.x providers

A provider with `addSpanProcessor()` can be passed directly:

<!-- check: skip (needs @opentelemetry/sdk-trace-base 1.x; the SDK's peer range is ^2) -->
```js
import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base';
import { init } from 'cloudbyte-tracer';

const provider = new BasicTracerProvider();
const tracer = init({ autoCapture: ['openai'], tracerProvider: provider });
```

### OpenTelemetry JS 2.x providers

From OpenTelemetry JS 2.0, span processors can only be given when the provider is constructed. Pass a **factory**: a synchronous function that receives the SDK's processor and returns your provider.

```js
import {
  BasicTracerProvider,
  ConsoleSpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { init } from 'cloudbyte-tracer';

let provider;
const tracer = init({
  tracerProvider: (cloudbyteProcessor) => {
    provider = new BasicTracerProvider({
      spanProcessors: [cloudbyteProcessor, new SimpleSpanProcessor(new ConsoleSpanExporter())],
    });
    return provider;
  },
});

await tracer.withSpan('request', { kind: 'agent' }, async () => {});

await tracer.shutdown(); // disables only the SDK's processor
await provider.shutdown(); // your application owns the provider
```

A 2.x provider that was constructed earlier cannot accept the SDK's processor; passing it prints `auto-capture unavailable; check optional dependencies` and the tracer falls back to manual tracing.

Register the provider globally (`trace.setGlobalTracerProvider(provider)` or your framework's equivalent) yourself if you need to; the SDK does not.

## Context

The SDK and your own instrumentations share the active OpenTelemetry context, so spans nest across them. In Node, if your application has registered a context manager, the SDK uses it; otherwise it registers `AsyncLocalStorageContextManager` and leaves it registered at shutdown.

## Span conversion

The SDK converts OpenInference spans to CloudByte spans. Spans without an OpenInference span kind (for example HTTP spans from other instrumentations) are sent as `custom` spans with their attributes; a root one still starts a run. See [Auto-capture](../auto-capture.md#what-is-recorded) for the mapping.
