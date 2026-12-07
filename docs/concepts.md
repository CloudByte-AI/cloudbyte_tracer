# Concepts

This page explains the model behind `cloudbyte-tracer`: what an agent, a run and a span are, what the SDK sends, and when it sends it. Each feature guide builds on these terms.

## Agents and agent keys

An **agent** is one deployed AI application that you register in CloudByte Agent Observability. Each agent has its own **agent key**: `cbagt_` followed by 32 letters and digits, for example `cbagt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`. The SDK sends the key as `Authorization: Bearer <key>` on every request. The key identifies the agent, so everything sent with it appears under that agent in CloudByte.

- Store the key in a secret manager and expose it to your process as the `CLOUDBYTE_AGENT_KEY` environment variable. Never commit it.
- A key that is missing or empty turns the SDK into a no-op: your code runs normally and nothing is sent. The SDK prints one line to stderr.
- A key the server refuses (HTTP 401), a disabled agent, or an organisation with Agent Observability turned off (HTTP 403) stops that tracer for the rest of the process. See [Delivery and shutdown](delivery-and-shutdown.md#authentication-failures).

You need a cloudbyte.ai account in an organisation with Agent Observability enabled to create agents and view their runs.

## Runs, traces and spans

| Term | Meaning |
| --- | --- |
| **Run** | One end-to-end piece of work by your agent, such as one user request or one job. CloudByte shows each run with its steps, timing, models, token usage, content and errors. |
| **Trace** | The SDK's representation of a run. One trace is one run. All spans in a trace share a `trace_id`. |
| **Span** | One timed step inside a run: a model call, a tool call, a retrieval or any block of your code. Spans nest: every span except the first has a parent. |
| **Root span** | The span with no parent. It starts the run and finishing it finishes the run. Give it kind `agent`. |

A run is created the first time the server sees a span with a new `trace_id`. The span tree comes from each span's `parent_span_id`.

```text
request            (agent, root)      <- one run
├── plan           (llm)
├── search_docs    (retrieval)
└── send_email     (tool)
    └── smtp       (custom)
```

## Span kinds

Every span has one of five kinds. CloudByte uses the kind to choose icons, group steps and run security checks.

| Kind | Use it for |
| --- | --- |
| `agent` | The root of a run, or a sub-agent. |
| `llm` | A call to a language model. Set `model` and token usage on it. |
| `tool` | A tool or function call that acts on the world: an API call, a database write, sending an email. |
| `retrieval` | Fetching context: vector search, document lookup, web search. |
| `custom` | Anything else. This is the default. |

An unknown kind is replaced with `custom`. Python prints a warning when this happens; Node replaces it silently.

## What a span carries

| Field | Set by | Notes |
| --- | --- | --- |
| `name` | You | Up to 200 characters. Longer names are cut. |
| `kind` | You | See above. |
| `started_at`, `ended_at` | SDK | UTC timestamps with milliseconds. |
| `status` | SDK or you | `ok`, `error` or `unset`. A span that finishes normally is `ok`; one that raises is `error`. |
| `error` | SDK or you | `{type, message}`. The message is cut to 4,096 characters. |
| `input`, `output` | You or auto-capture | Any JSON-serialisable value. Content: see [Privacy and redaction](privacy-and-redaction.md). |
| `model` | You or auto-capture | Up to 200 characters. |
| `usage` | You or auto-capture | `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`: non-negative integers. |
| `attributes` | You | A flat map of string keys to strings, numbers or booleans. At most 32 KB in total. |

The full wire format is in the [HTTP API reference](reference/http-api.md).

## Start copies and end copies

The SDK sends **copies** of a span, which the server merges by `span_id`:

- A **root span** sends a *start copy* when it begins and an *end copy* when it finishes. The start copy makes the run appear in CloudByte as *running* straight away.
- A **child span** sends only an *end copy*, when it finishes. Steps therefore appear when they complete.
- Since 0.1.1, a root's end copy is sent ahead of everything else queued, so a run is marked finished even if a shutdown deadline cuts sending short. See [Delivery and shutdown](delivery-and-shutdown.md#send-order).

Each copy is serialised **when it is queued**. Changing an object after passing it as `input` does not change what is sent.

## How sending works

Tracing never blocks or breaks your application:

1. When a span copy is ready, the SDK serialises it and puts it in an in-memory queue. This takes microseconds and never waits for the network.
2. A background sender (a daemon thread in Python, timers in Node) posts batches to `POST {base_url}/v1/agent-spans`.
3. Failures are retried within a small budget, then dropped with a message on stderr. Exceptions inside the SDK are caught and reported on stderr; they never reach your code.
4. Your process calls `shutdown()` (or `flush()`) before it exits so queued copies are sent.

Delivery is **best effort**: the queue lives in memory, so a process that is killed loses what it has not sent. See [Delivery and shutdown](delivery-and-shutdown.md).

## Manual tracing and auto-capture

There are two ways to create spans, and you can combine them in one run:

- **Manual tracing**: you open spans around your own code with `tracer.span(...)` (Python) or `tracer.withSpan(...)` (Node), or decorate functions. Works everywhere, with no extra dependencies. See [Manual tracing](manual-tracing.md).
- **Auto-capture**: optional OpenInference instrumentations record OpenAI, Anthropic and LangChain/LangGraph calls for you, including messages, model and token usage. See [Auto-capture](auto-capture.md).

A typical agent opens a manual `agent` root span per request and lets auto-capture record the model calls inside it.

## Runtime guard and security metadata (0.3.0)

Version 0.3.0 adds two optional features for CloudByte Agent Security:

- **RuntimeGuard** checks explicitly wrapped model and tool calls against the agent's runtime policy before they run, and can stop or hold them for approval. See [Runtime guard](runtime-guard.md).
- **Security metadata helpers** report configuration fingerprints, pseudonymous end-user and session IDs, and call destinations. See [Agent security metadata](agent-security.md).

Neither changes tracing unless you use it.

## Server limits at a glance

| Limit | Value | Where it is enforced |
| --- | --- | --- |
| Spans per request | 500 | Server rejects the whole request. The SDK never sends more. |
| Request body | 5 MB | Server rejects the whole request. The SDK keeps batches under 4 MB. |
| Requests per minute | 120 per agent | Server answers 429 with `Retry-After`. The SDK waits and retries. |
| Spans per run | 2,000 | Later new spans in that run are rejected individually. |
| Input or output per span | 64 KB stored | Larger content is cut and flagged as truncated. |
| Attributes per span | 32 KB | The SDK drops the largest attributes until they fit. |
| Span age | Run retention (default 90 days) | Spans that started before the retention window are rejected. |

Details and the exact error messages are in the [HTTP API reference](reference/http-api.md#span-object).
