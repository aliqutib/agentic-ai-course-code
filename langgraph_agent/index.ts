import "dotenv/config";
import {
  StateGraph,
  StateSchema,
  MessagesValue,
  START,
  END,
} from "@langchain/langgraph";
import {
  AIMessage,
  SystemMessage,
  ToolMessage,
  HumanMessage,
  isAIMessage,
} from "@langchain/core/messages";
import { ChatOpenRouter } from "@langchain/openrouter";

import { TavilySearch } from "@langchain/tavily";

//Types Imports
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { StructuredToolInterface } from "@langchain/core/tools";

const AgentState = new StateSchema({
  messages: MessagesValue,
});

class Agent {
  private systemPrompt: string;
  private tools: Record<string, StructuredToolInterface>;
  private model: ReturnType<NonNullable<BaseChatModel["bindTools"]>>;
  public graph: unknown;

  constructor(
    model: BaseChatModel,
    tools: StructuredToolInterface[],
    systemPrompt = "",
  ) {
    this.systemPrompt = systemPrompt;
    this.tools = Object.fromEntries(tools.map((t) => [t.name, t]));
    this.model = model.bindTools!(tools);

    const workflow = new StateGraph(AgentState)
      .addNode("llm", this.callLLM)
      .addNode("action", this.takeAction)
      .addEdge(START, "llm")
      .addConditionalEdges("llm", this.existsAction, {
        action: "action",
        [END]: END,
      })
      .addEdge("action", "llm");

    this.graph = workflow.compile();
  }

  private existsAction = (
    state: typeof AgentState.State,
  ): "action" | typeof END => {
    const lastMessage = state.messages.at(-1);
    if (
      lastMessage &&
      AIMessage.isInstance(lastMessage) &&
      lastMessage.tool_calls &&
      lastMessage.tool_calls?.length > 0
    )
      return "action";

    return END;
  };

  private callLLM = async (state: typeof AgentState.State) => {
    const message = this.systemPrompt
      ? [new SystemMessage(this.systemPrompt), ...state.messages]
      : state.messages;

    const response = await this.model.invoke(message);
    return { messages: [response] };
  };

  private takeAction = async (state: typeof AgentState.State) => {
    const lastMessage = state.messages.at(-1);
    const toolCalls =
      lastMessage && AIMessage.isInstance(lastMessage)
        ? (lastMessage.tool_calls ?? [])
        : [];

    const results: ToolMessage[] = [];

    for (const t of toolCalls) {
      console.log(`Calling Tool: ${t.name}`);
      const tool = this.tools[t.name];

      let result: unknown;

      if (!tool) {
        console.log("....tool not available....");
        result = "Tool not available. Retry with available tools";
      } else {
        result = await tool.invoke(t.args);
      }

      results.push(
        new ToolMessage({
          tool_call_id: t.id ?? "",
          name: t.name,
          content: typeof result === "string" ? result : JSON.stringify(result),
        }),
      );
    }

    console.log("Back to Model");
    return { messages: results };
  };
}

const llm = new ChatOpenRouter({
  model: "openrouter/free",
  apiKey: process.env.OPEN_ROUTER_KEY,
});
const tool = new TavilySearch({ maxResults: 4 });

const systemPrompt =
  "You are a smart research assistant. Use the search engine to look up information. You are allowed to make multiple calls (either together or in sequence). Only look up information when you are sure of what you want. If you need to look up some information before asking a follow up question, you are allowed to do that!";

const agent = new Agent(llm, [tool], systemPrompt);

const finalState = await agent.graph.invoke({
  messages: [new HumanMessage("Open my file named Hi.txt saved in D:/")],
});

console.log(finalState.messages.at(-1)?.content);
