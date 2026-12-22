import { describe, expect, it } from "vitest";
import { bindAgentRunBudget } from "./agent-loop-budget.js";
import {
  captureAgent,
  makeAssistantMessage,
  makeCall,
  makeLabeledTool,
  makeTool,
  reply,
  toolResultMessages,
} from "./agent-loop.test-support.js";
import { setInternalToolRepeatPolicy } from "./internal-hooks.js";

const answer = [{ type: "text" as const, text: "done" }];

describe("agent run budget", () => {
  it("stops a changing tool loop before a thirteenth model request", async () => {
    const executed: string[] = [];
    const { agent, requests, events } = captureAgent([makeLabeledTool("read", executed)], {}, [
      ...Array.from({ length: 13 }, (_, index) => [
        { ...makeCall("read", String(index)), arguments: { title: String(index) } },
      ]),
      answer,
    ]);
    await agent.prompt("start");
    expect(requests).toHaveLength(12);
    expect(executed).toHaveLength(12);
    expect(events.at(-1)?.type).toBe("agent_end");
    expect(agent.state.messages.at(-1)).toMatchObject({
      stopReason: "error",
      errorCode: "run_budget_exhausted",
      errorMessage: expect.stringContaining("12 model requests"),
    });
  });

  it("rejects an entire over-budget batch before dispatch even with repeat checks off", async () => {
    const executed: string[] = [];
    const calls = Array.from({ length: 31 }, (_, index) => makeCall("probe", String(index)));
    const { agent, requests, events } = captureAgent([makeTool("probe", executed)], {}, [
      calls,
      [makeCall("probe", "31"), makeCall("probe", "overflow")],
      answer,
    ]);
    setInternalToolRepeatPolicy(agent, { enabled: false });
    await agent.prompt("start");
    expect(requests).toHaveLength(2);
    expect(executed).toHaveLength(31);
    expect(toolResultMessages(events).slice(-2)).toMatchObject([
      { toolCallId: "31", isError: true, details: { deniedReason: "run_budget_exhausted" } },
      { toolCallId: "overflow", isError: true, details: { deniedReason: "run_budget_exhausted" } },
    ]);
    expect(agent.state.messages.at(-1)).toMatchObject({
      errorCode: "run_budget_exhausted",
      errorMessage: expect.stringContaining("32 tool calls"),
    });
  });

  it("shares the run budget across embedded attempts and isolates independent runs", async () => {
    const sequence = { value: 0 };
    const { agent, requests } = captureAgent(
      [],
      {},
      Array.from({ length: 13 }, () => answer),
    );
    bindAgentRunBudget(agent, sequence);
    for (let request = 0; request < 12; request++) {
      await agent.prompt("continue");
    }
    expect(requests).toHaveLength(12);
    expect(agent.state.messages.at(-1)).toMatchObject({ stopReason: "stop" });

    const retry = captureAgent([], {}, [answer]);
    bindAgentRunBudget(retry.agent, sequence);
    await retry.agent.prompt("retry");
    expect(retry.requests).toHaveLength(0);
    expect(retry.agent.state.messages.at(-1)).toMatchObject({ errorCode: "run_budget_exhausted" });
    bindAgentRunBudget(retry.agent, { value: 0 });
    await retry.agent.prompt("new run");
    expect(retry.requests).toHaveLength(1);
  });

  it("checks cumulative usage before the next model call and resets on a new run", async () => {
    let calls = 0;
    const { agent, requests } = captureAgent([], {
      streamFn: () => {
        const message = makeAssistantMessage(answer);
        message.endTurn = ++calls > 4;
        message.usage = { ...message.usage, input: 40_000, output: 10_000 };
        return reply(message);
      },
    });
    for (const prompt of ["first", "next"]) {
      await agent.prompt(prompt);
      expect(agent.state.messages.at(-1)).toMatchObject({
        errorCode: "run_budget_exhausted",
        errorMessage: expect.stringContaining("100,000 reported tokens"),
      });
    }
    expect(requests).toHaveLength(4);
  });
});
