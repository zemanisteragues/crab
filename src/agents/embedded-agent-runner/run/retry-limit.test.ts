import { describe, expect, it } from "vitest";
import { createRunRetryBudget } from "./retry-budget.js";
import { handleRetryLimitExhaustion } from "./retry-limit.js";

function handleRetryLimit(replayInvalid = false) {
  return handleRetryLimitExhaustion({
    message: "Exceeded retry limit after 4 attempts (max=4).",
    decision: { action: "return_error_payload" },
    provider: "anthropic",
    model: "test-model",
    durationMs: 1,
    agentMeta: {
      sessionId: "session-1",
      provider: "anthropic",
      model: "test-model",
    },
    replayInvalid: replayInvalid || undefined,
  });
}

describe("embedded run retry limit", () => {
  it("keeps recovery bounded independently of profile count", () => {
    expect(createRunRetryBudget().maxAttempts).toBe(4);
  });

  it("returns a visible blocked retry-limit payload", () => {
    const result = handleRetryLimit();

    expect(result.payloads).toEqual([
      {
        text: expect.stringContaining("repeated internal retries"),
        isError: true,
      },
    ]);
    expect(result.meta.error?.kind).toBe("retry_limit");
    expect(result.meta.livenessState).toBe("blocked");
  });

  it("preserves replay invalidation when retry exhaustion follows side effects", () => {
    const result = handleRetryLimit(true);

    expect(result.meta.error?.kind).toBe("retry_limit");
    expect(result.meta.replayInvalid).toBe(true);
    expect(result.meta.livenessState).toBe("blocked");
  });
});
