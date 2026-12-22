import { describe, expect, it } from "vitest";
import {
  beginRunAttempt,
  createRunRetryBudget,
  isRunRetryBudgetExhausted,
  recordRunModelProgress,
  recordRunRetry,
} from "./retry-budget.js";

describe("run retry budget", () => {
  it("caps total dispatches even when every continuation makes progress", () => {
    const budget = createRunRetryBudget();

    for (let step = 0; step < 12; step += 1) {
      expect(isRunRetryBudgetExhausted(budget)).toBe(false);
      beginRunAttempt(budget);
      recordRunModelProgress(budget);
      recordRunRetry(budget, "progress_continuation");
    }

    expect(budget.attemptsCounted).toBe(0);
    expect(isRunRetryBudgetExhausted(budget)).toBe(true);
  });

  it("does not erase retries used before a progress continuation", () => {
    const budget = createRunRetryBudget();
    for (let retry = 0; retry < 3; retry += 1) {
      beginRunAttempt(budget);
      recordRunRetry(budget, "recovery");
    }

    beginRunAttempt(budget);
    recordRunRetry(budget, "progress_continuation");
    expect(budget.attemptsCounted).toBe(3);
    expect(isRunRetryBudgetExhausted(budget)).toBe(false);

    beginRunAttempt(budget);
    recordRunRetry(budget, "recovery");
    expect(isRunRetryBudgetExhausted(budget)).toBe(true);
  });
});
