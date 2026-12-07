# Serverless functions, queue workers and batch jobs

Short-lived and multi-process environments need two things from you: create the tracer in the right process, and give it time to send before the process is frozen or exits. Background: [Delivery and shutdown](../delivery-and-shutdown.md).

- [AWS Lambda](#aws-lambda)
- [Queue workers](#queue-workers) (Celery, multiprocessing)
- [Batch and cron jobs](#batch-and-cron-jobs)

## AWS Lambda

Lambda freezes the execution environment as soon as the handler returns, and with it the SDK's sender. Create the tracer once per cold start, outside the handler, and **flush inside the handler** before returning. The same pattern applies to Google Cloud Functions, Azure Functions and similar platforms.

### Python

```python
import json

from cloudbyte_tracer import init

tracer = init(service_name="lambda-agent")  # once per cold start


def handler(event, context):
    try:
        with tracer.span("invocation", kind="agent", input=event) as run:
            if context is not None:
                run.set_attribute("aws.request_id", context.aws_request_id)
            body = {"answer": "42"}
            run.set_output(body)
            return {"statusCode": 200, "body": json.dumps(body)}
    finally:
        tracer.flush(timeout=2)


print(handler({"question": "meaning of life"}, None))
```

### Node.js

```js
import { init } from 'cloudbyte-tracer';

const tracer = init({ serviceName: 'lambda-agent' }); // once per cold start

export const handler = async (event, context) => {
  try {
    return await tracer.withSpan('invocation', { kind: 'agent', input: event }, async (run) => {
      if (context) run.setAttribute('aws.request_id', context.awsRequestId);
      const body = { answer: '42' };
      run.setOutput(body);
      return { statusCode: 200, body: JSON.stringify(body) };
    });
  } finally {
    await tracer.flush(2000);
  }
};

console.log(await handler({ question: 'meaning of life' }));
```

Notes:

- Store the agent key in AWS Secrets Manager or Parameter Store and expose it as the `CLOUDBYTE_AGENT_KEY` environment variable, or read it at cold start and pass it as `api_key` / `apiKey`.
- Keep the flush timeout well below the function timeout. Flushing usually takes one HTTP round trip.
- Do not call `shutdown()` in the handler: the next invocation in the same environment would find the tracer stopped.
- For streaming responses (Lambda response streaming), flush after the stream has ended.

## Queue workers

### Celery

Celery's default prefork pool runs tasks in forked child processes, which do not inherit the SDK's sender thread. Create the tracer in each child with the `worker_process_init` signal, shut it down with `worker_process_shutdown`, and open a root span per task:

<!-- check: import -->
```python
import cloudbyte_tracer
from celery import Celery
from celery.signals import worker_process_init, worker_process_shutdown

app = Celery("agent", broker="redis://localhost:6379/0")


@worker_process_init.connect
def start_tracing(**kwargs):
    cloudbyte_tracer.init(service_name="agent-worker", auto_capture=True)


@worker_process_shutdown.connect
def stop_tracing(**kwargs):
    cloudbyte_tracer.shutdown()


@app.task
def summarise_document(document_id: str) -> str:
    tracer = cloudbyte_tracer.get_tracer()
    with tracer.span("summarise_document", kind="agent", input={"document_id": document_id}) as run:
        summary = f"summary of {document_id}"
        run.set_output(summary)
        return summary
```

With the `solo`, `threads` or `gevent` pools there is no fork, so initialising at import time also works.

### multiprocessing

Initialise the tracer inside each child process, which works with every start method (`fork`, `spawn`, `forkserver`). `multiprocessing` children end without running `atexit` handlers, and `Pool` terminates its workers when the `with` block ends, so **flush at the end of each task**:

```python
from multiprocessing import Pool

import cloudbyte_tracer


def init_worker() -> None:
    cloudbyte_tracer.init(service_name="batch-worker")


def process(item: int) -> int:
    try:
        with cloudbyte_tracer.get_tracer().span(f"item_{item}", kind="agent") as run:
            run.set_output(item * 2)
            return item * 2
    finally:
        cloudbyte_tracer.flush(timeout=5)


if __name__ == "__main__":
    with Pool(processes=2, initializer=init_worker) as pool:
        print(pool.map(process, range(4)))
```

In Node, each `worker_threads` worker and each child process needs its own `init()`.

## Batch and cron jobs

A job typically creates many spans quickly and then exits. Open one root span per unit of work (per document, per customer, per item) rather than one for the whole job: each becomes its own run, and a run is limited to 2,000 spans. Then give sending time before exiting.

```python
from cloudbyte_tracer import init

tracer = init(service_name="nightly-enrichment")

records = [{"id": i} for i in range(5)]
for record in records:
    with tracer.span("enrich_record", kind="agent", input=record) as run:
        run.set_output({**record, "enriched": True})

tracer.flush(timeout=60)  # allow up to a minute for the backlog
tracer.shutdown()
```

```js
import { init } from 'cloudbyte-tracer';

const tracer = init({ serviceName: 'nightly-enrichment' });

const records = Array.from({ length: 5 }, (_, id) => ({ id }));
for (const record of records) {
  await tracer.withSpan('enrich_record', { kind: 'agent', input: record }, async (run) => {
    run.setOutput({ ...record, enriched: true });
  });
}

const delivered = await tracer.flush(60_000); // allow up to a minute for the backlog
if (!delivered) console.error('cloudbyte: some spans were not sent before the deadline');
await tracer.shutdown();
```

Large jobs:

- The server accepts 120 requests a minute per agent. The SDK retries after `429` responses, but a sustained excess slows the job's sending down. Raise `flush_interval` / `flushInterval` so each request carries more spans.
- The in-memory queue holds 10,000 copies (8 MB). A job that produces spans much faster than they can be sent drops the oldest; flush periodically (for example every few hundred records) to keep the queue short.
- In Python, `flush()` prints `flush timed out with N span(s) still unsent` when the deadline passes; in Node, `flush()` resolves to `false`. Check for this in CI or job logs.
