export type RunRetryKind = "progress_continuation" | "recovery";

export type RunRetryBudget = {
  attemptsDispatched: number;
  attemptsCounted: number;
  readonly maxAttempts: number;
  readonly maxDispatches: number;
};

export function createRunRetryBudget(): RunRetryBudget {
  return { attemptsDispatched: 0, attemptsCounted: 0, maxAttempts: 4, maxDispatches: 12 };
}

export function isRunRetryBudgetExhausted(budget: RunRetryBudget): boolean {
  return (
    budget.attemptsCounted >= budget.maxAttempts ||
    budget.attemptsDispatched >= budget.maxDispatches
  );
}

export function beginRunAttempt(budget: RunRetryBudget): void {
  budget.attemptsDispatched += 1;
  budget.attemptsCounted += 1;
}

export function recordRunModelProgress(budget: RunRetryBudget): void {
  budget.attemptsCounted = 1;
}

export function recordRunRetry(budget: RunRetryBudget, kind: RunRetryKind): void {
  if (kind === "progress_continuation") {
    budget.attemptsCounted = Math.max(0, budget.attemptsCounted - 1);
  }
}

export type RunModelWorkState = {
  hasModelWork: boolean;
};

export type ProviderRetryState = RunModelWorkState & {
  transientRetryCount: number;
  outputLimitRetryCount: number;
  rateLimitSeen: boolean;
  sharedTpmFallback: boolean;
  transientRetryWindowStartMs: number | null;
  transientRetryResumedAtMs: number | null;
};

export function createProviderRetryState(): ProviderRetryState {
  return {
    hasModelWork: false,
    transientRetryCount: 0,
    outputLimitRetryCount: 0,
    rateLimitSeen: false,
    sharedTpmFallback: false,
    transientRetryWindowStartMs: null,
    transientRetryResumedAtMs: null,
  };
}
