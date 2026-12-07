# Web servers

In a web service, each request your agent handles is usually one run. Open an `agent` root span per request, create the tracer once at startup, and shut it down when the server stops.

- [FastAPI](#fastapi)
- [Flask](#flask)
- [Express](#express)

## FastAPI

Create the tracer in the lifespan handler so that it is shut down with the server, and open the root span in the route, where you have the request content:

<!-- check: import -->
```python
from contextlib import asynccontextmanager

from fastapi import FastAPI
from openai import AsyncOpenAI
from pydantic import BaseModel

from cloudbyte_tracer import init

tracer = None
client = AsyncOpenAI()


@asynccontextmanager
async def lifespan(app: FastAPI):
    global tracer
    tracer = init(auto_capture=["openai"], service_name="support-api")
    yield
    tracer.shutdown()


app = FastAPI(lifespan=lifespan)


class Question(BaseModel):
    user_id: str
    text: str


@app.post("/ask")
async def ask(question: Question) -> dict:
    with tracer.span("ask", kind="agent", input=question.model_dump()) as run:
        completion = await client.chat.completions.create(
            model="gpt-4o-mini", messages=[{"role": "user", "content": question.text}]
        )
        answer = completion.choices[0].message.content
        run.set_output(answer)
        return {"answer": answer, "trace_id": run.trace_id}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, port=8000)
```

Returning the `trace_id` lets you find the run in CloudByte from a support ticket or a log line.

To trace every request without touching each route, use a middleware. FastAPI runs the route in a context copied from the middleware, so spans opened in the route nest under the request span:

<!-- check: import -->
```python
from fastapi import FastAPI, Request

from cloudbyte_tracer import init

tracer = init(service_name="support-api")
app = FastAPI()


@app.middleware("http")
async def trace_requests(request: Request, call_next):
    with tracer.span(f"{request.method} {request.url.path}", kind="agent") as run:
        response = await call_next(request)
        run.set_attribute("http.status_code", response.status_code)
        if response.status_code >= 500:
            run.set_status("error", error_type="HTTPError", error_message=str(response.status_code))
        return response


@app.get("/health")
async def health() -> dict:
    return {"ok": True}
```

With a streaming response, the request span ends when the middleware returns, before the body has been streamed; trace the generation inside the route instead.

Use the run's root for requests that actually involve your agent. Health checks and static files produce runs too if you trace them, which clutters CloudByte; skip those paths in the middleware.

## Flask

Initialise at import time of your app module, and open the root span in the view:

<!-- check: import -->
```python
from flask import Flask, jsonify, request

from cloudbyte_tracer import init

tracer = init(service_name="support-api")
app = Flask(__name__)


@app.post("/ask")
def ask():
    payload = request.get_json()
    with tracer.span("ask", kind="agent", input=payload) as run:
        answer = f"You asked: {payload['text']}"
        run.set_output(answer)
        return jsonify(answer=answer, trace_id=run.trace_id)
```

The tracer is shut down automatically when the interpreter exits normally. Under Gunicorn:

- Without `--preload`, each worker imports your app after forking, so initialising at import time works.
- With `--preload`, the app is imported before forking and the sender thread does not survive the fork. Call `init()` in Gunicorn's `post_fork` hook instead:

<!-- check: import -->
```python
# gunicorn.conf.py
import cloudbyte_tracer


def post_fork(server, worker):
    cloudbyte_tracer.init(service_name="support-api")


def worker_exit(server, worker):
    cloudbyte_tracer.shutdown()
```

In that setup, use the module-level API in your views (`cloudbyte_tracer.get_tracer().span(...)` or the `@trace` decorator), because the tracer is created after your module is imported.

## Express

Open the root span in a middleware and keep it open until the response finishes. Handlers that run after `next()` inherit the span, so their spans and auto-captured model calls nest under it:

<!-- check: compile -->
```js
import express from 'express';
import OpenAI from 'openai';
import { init } from 'cloudbyte-tracer';

const tracer = init({
  autoCapture: ['openai'],
  modules: { openai: OpenAI },
  serviceName: 'support-api',
});
const client = new OpenAI();
const app = express();
app.use(express.json());

app.use((req, res, next) =>
  tracer.withSpan(`${req.method} ${req.path}`, { kind: 'agent', input: req.body }, (run) => {
    res.locals.run = run;
    return new Promise((resolve) => {
      // 'close' fires when the response has been sent, or when the client disconnects.
      res.once('close', () => {
        run.setAttribute('http.status_code', res.statusCode);
        if (res.statusCode >= 500) run.setStatus('error');
        resolve();
      });
      next();
    });
  }),
);

app.post('/ask', async (req, res) => {
  const completion = await client.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: req.body.text }],
  });
  const answer = completion.choices[0].message.content;
  res.locals.run.setOutput(answer);
  res.json({ answer, traceId: res.locals.run.traceId });
});

const server = app.listen(3000);

process.once('SIGTERM', () => {
  server.close(async () => {
    await tracer.shutdown();
    process.exit(0);
  });
});
```
