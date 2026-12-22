import type { Usage } from "@openclaw/llm-core";

export const RUN_BUDGET_EXHAUSTED = "run_budget_exhausted";
const MAX_REQUESTS = 12;
const MAX_TOOLS = 32;
const MAX_REPORTED_TOKENS = 100_000;

const requestStop = `Crab stopped this run after ${MAX_REQUESTS} model requests. Review the results before continuing.`;
const toolStop = `Crab blocked a batch that would exceed ${MAX_TOOLS} tool calls. Review the results before continuing.`;
const tokenStop = `Crab stopped this run at the threshold of ${MAX_REPORTED_TOKENS.toLocaleString("en-US")} reported tokens. Shorten the task before continuing.`;

export function formatRunBudgetStop(message?: string): string {
  return message === requestStop || message === toolStop || message === tokenStop
    ? message
    : "Crab stopped this run at its usage limit. Review the results before continuing.";
}

function positive(value: number | undefined): number {
  return value !== undefined && value > 0 ? value : 0;
}

export class AgentLoopBudget {
  private requests = 0;
  private tools = 0;
  private reportedTokens = 0;
  toolStopReason?: string;

  beginRequest(): string | undefined {
    if (this.toolStopReason) {
      return this.toolStopReason;
    }
    if (this.reportedTokens >= MAX_REPORTED_TOKENS) {
      return tokenStop;
    }
    if (this.requests >= MAX_REQUESTS) {
      return requestStop;
    }
    this.requests += 1;
    return undefined;
  }

  recordUsage(usage: Usage | undefined): void {
    if (usage) {
      this.reportedTokens += Math.max(
        positive(usage.totalTokens),
        positive(usage.input) +
          positive(usage.output) +
          positive(usage.cacheRead) +
          positive(usage.cacheWrite),
      );
    }
  }

  reserveTools(count: number): string | undefined {
    if (this.toolStopReason || this.tools + count > MAX_TOOLS) {
      this.toolStopReason = toolStop;
      return toolStop;
    }
    this.tools += count;
    return undefined;
  }
}

const budgets = new WeakMap<object, AgentLoopBudget>();

export function bindAgentRunBudget(agent: object, modelCallSequence: { value: number }): void {
  const budget = budgets.get(modelCallSequence) ?? new AgentLoopBudget();
  budgets.set(modelCallSequence, budget);
  budgets.set(agent, budget);
}

export function copyAgentRunBudget(agent: object, config: object): void {
  const budget = budgets.get(agent);
  if (budget) {
    budgets.set(config, budget);
  }
}

export function resolveAgentRunBudget(config: object): AgentLoopBudget {
  return budgets.get(config) ?? new AgentLoopBudget();
}
