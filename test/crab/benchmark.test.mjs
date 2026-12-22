import assert from "node:assert/strict";
import { test } from "node:test";
import { compareReports, summarize } from "../../scripts/bench-crab.mjs";

function report(samplesMs) {
  return {
    host: { node: "v24.24.0", cpu: "fixture" },
    settings: { version: 1, suite: "ui", runs: samplesMs.length, warmup: 1 },
    results: { "ui.chat": { samplesMs, counts: { modelCalls: 1 } } },
  };
}

test("timings retain run order and withhold p95 for a small sample", () => {
  const samples = [4, 2, 1, 90];
  assert.deepEqual(summarize(samples, 4), { minMs: 1, medianMs: 3, p95Ms: null, maxMs: 90 });
  assert.deepEqual(samples, [4, 2, 1, 90]);
  for (const bad of [[], [1, 2], [1, 2, 3, null], [1, 2, 3, Infinity], [1, 2, 3, -1]]) {
    assert.throws(() => summarize(bad, 4), /incomplete/);
  }
});

test("a 20% median increase fails even when the stored summary is stale", () => {
  const baseline = report([99, 101, 100, 102, 97]);
  baseline.results["ui.chat"].medianMs = 999;
  const slow = compareReports(report([119, 121, 120, 122, 118]), baseline);
  assert.equal(slow.percentChange["ui.chat"].medianMs, 20);
  assert.deepEqual(slow.regressions, ["ui.chat medianMs"]);
  const below = compareReports(report([80, 100, 119, 130, 140]), baseline);
  assert.deepEqual(below.regressions, []);
});

test("a slower p95 is detected when the median stays flat", () => {
  const baseline = report(Array(20).fill(100));
  const candidate = report([...Array(18).fill(100), 125, 180]);
  const changes = compareReports(candidate, baseline);
  assert.deepEqual(changes.percentChange["ui.chat"], { medianMs: 0, p95Ms: 25 });
  assert.deepEqual(changes.regressions, ["ui.chat p95Ms"]);
});

test("comparison rejects different workloads, work counts, hosts and sample plans", () => {
  const current = report([4, 3, 5, 2, 6]);
  const baseline = structuredClone(current);
  assert.deepEqual(compareReports(current, baseline).regressions, []);
  for (const mismatch of [
    { host: { ...baseline.host, cpu: "another" } },
    { settings: { ...baseline.settings, warmup: 0 } },
    { results: { "cli.chat": baseline.results["ui.chat"] } },
    { results: { "ui.chat": { samplesMs: [4, 3, 5, 2, 6], counts: { modelCalls: 2 } } } },
    { results: { "ui.chat": { samplesMs: [1, 2, 3, 4] } } },
  ]) {
    assert.throws(
      () => compareReports(current, { ...baseline, ...mismatch }),
      /matching|Different|incomplete/,
    );
  }
  const tiny = report([1, 2, 3]);
  assert.throws(() => compareReports(tiny, tiny), /at least 5/);
});
