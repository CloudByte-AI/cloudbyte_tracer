# LangChain and LangGraph

Record LangChain runnables and LangGraph graphs as a tree of spans: the graph, each node, each chat-model call (with messages, model and token usage), tools and retrievers.

## Python

```sh
pip install "cloudbyte-tracer[langchain]" langgraph langchain-openai
```

```python
from typing import TypedDict

from langchain_openai import ChatOpenAI
from langgraph.graph import END, START, StateGraph

from cloudbyte_tracer import init

tracer = init(auto_capture=["langchain"])
llm = ChatOpenAI(model="gpt-4o-mini")  # reads OPENAI_API_KEY


class State(TypedDict):
    question: str
    answer: str


def respond(state: State) -> dict:
    reply = llm.invoke([("user", state["question"])])
    return {"answer": reply.content}


graph = StateGraph(State)
graph.add_node("respond", respond)
graph.add_edge(START, "respond")
graph.add_edge("respond", END)
app = graph.compile()

with tracer.span("support_request", kind="agent"):
    result = app.invoke({"question": "What are your opening hours?", "answer": ""})
    print(result["answer"])

tracer.shutdown()
```

The run shows `support_request` → the graph → the `respond` node → the chat-model call.

### Direct client calls inside nodes

Nodes often call a provider SDK directly. Enable that integration too; the SDK links the call to the node it was made in:

```python
from typing import TypedDict

from langgraph.graph import END, START, StateGraph
from openai import OpenAI

from cloudbyte_tracer import init

tracer = init(auto_capture=["langchain", "openai"])
client = OpenAI()


class State(TypedDict):
    result: str


def respond(state: State) -> dict:
    completion = client.chat.completions.create(
        model="gpt-4o-mini", messages=[{"role": "user", "content": "Say hi."}]
    )
    return {"result": completion.choices[0].message.content}


graph = StateGraph(State)
graph.add_node("respond", respond)
graph.add_edge(START, "respond")
graph.add_edge("respond", END)
app = graph.compile()

with tracer.span("request", kind="agent"):
    print(app.invoke({"result": ""})["result"])

tracer.shutdown()
```

### Manual spans inside nodes

Manual spans opened inside a node nest under that node:

```python
from typing import TypedDict

from langgraph.graph import END, START, StateGraph

from cloudbyte_tracer import init

tracer = init(auto_capture=["langchain"])


class State(TypedDict):
    query: str
    docs: list


def retrieve(state: State) -> dict:
    with tracer.span("vector_search", kind="retrieval", input={"query": state["query"]}) as span:
        docs = ["doc-1", "doc-2"]
        span.set_output(docs)
    return {"docs": docs}


graph = StateGraph(State)
graph.add_node("retrieve", retrieve)
graph.add_edge(START, "retrieve")
graph.add_edge("retrieve", END)
app = graph.compile()

with tracer.span("rag_request", kind="agent"):
    print(app.invoke({"query": "refund policy", "docs": []})["docs"])

tracer.shutdown()
```

## Node.js

```sh
npm install cloudbyte-tracer @langchain/core @langchain/langgraph @langchain/openai \
  @opentelemetry/api @opentelemetry/sdk-trace-base @opentelemetry/context-async-hooks \
  @arizeai/openinference-instrumentation-langchain
```

Pass the namespace of `@langchain/core/callbacks/manager` as `modules.langchain`:

```js
import * as callbacks from '@langchain/core/callbacks/manager';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { ChatOpenAI } from '@langchain/openai';
import { init } from 'cloudbyte-tracer';

const tracer = init({ autoCapture: ['langchain'], modules: { langchain: callbacks } });
const llm = new ChatOpenAI({ model: 'gpt-4o-mini' }); // reads OPENAI_API_KEY

const State = Annotation.Root({ question: Annotation(), answer: Annotation() });
const app = new StateGraph(State)
  .addNode('respond', async (state) => ({
    answer: (await llm.invoke([['user', state.question]])).content,
  }))
  .addEdge(START, 'respond')
  .addEdge('respond', END)
  .compile();

await tracer.withSpan('support_request', { kind: 'agent' }, async () => {
  const result = await app.invoke({ question: 'What are your opening hours?' });
  console.log(result.answer);
});

await tracer.shutdown();
```

To record direct OpenAI client calls inside nodes as well, use `autoCapture: ['langchain', 'openai']` and `modules: { langchain: callbacks, openai: OpenAI }`.

## How the nesting works

OpenInference records LangChain runs through LangChain callbacks, which create OpenTelemetry spans without making them the active span. On its own, that would make a direct provider call or a manual span inside a node appear outside the node. The SDK bridges the two: when a span starts, it looks up LangChain's current run and, if that run descends from the active span, uses it as the parent. Real OpenTelemetry IDs and parent links are kept; nothing is invented.

In Node, the bridge relies on internal details of `@langchain/core` and of the OpenInference LangChain instrumentation. The tested ranges are the SDK's peer dependency ranges (`@arizeai/openinference-instrumentation-langchain` `^4.2.4`); after upgrading either library, check that runs still nest as expected.

## Kind mapping

| LangChain / OpenInference | CloudByte kind |
| --- | --- |
| Chat model, LLM | `llm` |
| Tool | `tool` |
| Retriever, reranker | `retrieval` |
| Agent | `agent` |
| Outermost chain or graph (no parent) | `agent` |
| Nested chain, graph node, other | `custom` |

With a manual `agent` root, the graph itself is nested and recorded as `custom`.
