import assert from "node:assert/strict";
import { test } from "node:test";
import { createJobReporter, runJob } from "../../scripts/crab-lab/runner.mjs";

const home = "/private/tmp/cl-fake-dir";
function capture(suite) {
  const lines = [];
  const updates = [];
  const options = {
    suite,
    home,
    onLine: (line) => lines.push(line),
    onProgress: (progress) => updates.push(progress),
  };
  return { lines, updates, options, ...createJobReporter(options) };
}

test("the real benchmark checks stream individual results and cumulative totals", async () => {
  const { options, updates, lines } = capture("checks");
  const result = await runJob(options);
  assert.equal(result.code, 0);
  assert.ok(result.passed >= 4);
  assert.equal(lines.filter((line) => line.startsWith("✔ ")).length, result.passed);
  assert.equal(updates.length, result.passed);
  assert.deepEqual(updates[0], { passed: 1, failed: 0, skipped: 0 });
  assert.deepEqual(result, { code: 0, ...updates.at(-1) });
});

test("cancellation stops a running child and does not prevent another run", async () => {
  const controller = new AbortController();
  const lines = [];
  const cancelled = await runJob({
    suite: "checks",
    signal: controller.signal,
    onProgress: () => controller.abort(),
    onLine: (line) => lines.push(line),
  });
  assert.equal(cancelled.code, 130);
  assert.equal(cancelled.failed, 0);
  assert.ok(lines.at(-1).includes("cancelled"));
  const cancelledBeforeStart = await runJob({ suite: "checks", signal: controller.signal });
  assert.deepEqual(cancelledBeforeStart, { code: 130, passed: 0, failed: 0, skipped: 0 });
  assert.equal((await runJob({ suite: "checks" })).code, 0);
});

test("only named jobs and the allowed benchmark sample plans can run", async () => {
  for (const suite of ["constructor", "path/to/test.mjs", "bench-all --help", "--eval"]) {
    await assert.rejects(runJob({ suite }), /Unknown Crab suite/);
  }
  for (const runs of [0, 2, 21, "5", "1 --help"]) {
    await assert.rejects(runJob({ suite: "bench-all", runs }), /Benchmark runs/);
  }
});

test("failure details after a Node summary retain the case name without counting twice", () => {
  const { write, finish, lines } = capture("business");
  write("✔ stock report (12ms)");
  write("﹣ optional integration (1ms) # SKIP");
  write("✖ blocked save (5ms)");
  write("ℹ tests 3");
  write("ℹ fail 1");
  write("✖ blocked save (5ms)");
  write(`  \x1b[31mError: Access denied at ${home}/draft token=hidden-value\x1b[0m`);
  write("actual: sensitive-message");
  assert.deepEqual(finish(1), { code: 1, passed: 1, failed: 1, skipped: 1 });
  assert.ok(lines.at(-2).includes("blocked save"));
  assert.ok(lines.at(-1).includes("Access denied"));
  assert.ok(!lines.join("\n").includes("\x1b"));
  assert.ok(!/cl-fake-dir|hidden-value|sensitive-message/u.test(lines.join("\n")));
});

test("Vitest totals include all shards and exclude repeated failure headers", () => {
  const { write, finish, lines, updates } = capture("openclaw");
  write(" ✓ |unit| a.test.ts > approved 1ms");
  write(" Tests  1 passed (1)");
  write(" × |agents| b.test.ts > rejected 5ms");
  write(" FAIL  |agents| b.test.ts > rejected");
  write(" AssertionError: expected 'private-value' to equal 'another-value'");
  write(" Tests  1 failed | 2 passed | 1 skipped (4)");
  for (let i = 0; i < 125; i++) {
    write(` ✓ |unit| later.test.ts > case ${i} 1ms`);
  }
  write(" Tests  125 passed (125)");
  assert.deepEqual(updates[2], { passed: 1, failed: 1, skipped: 0 });
  assert.deepEqual(finish(1), { code: 1, passed: 128, failed: 1, skipped: 1 });
  assert.ok(lines.at(-2).includes("b.test.ts > rejected"));
  assert.ok(lines.at(-1).includes("AssertionError"));
  assert.ok(!lines.join("\n").includes("private-value"));
});

test("benchmark progress counts verified workloads and keeps a safe failure reason", () => {
  const { write, finish, lines } = capture("bench-all");
  write("[crab] Verified gateway.start (20 samples)");
  write("[crab] Verified gateway.memoryRead (20 samples)");
  write("Could not launch sandboxed Chromium. Set CHROME_BIN to a Chrome or Chromium executable");
  write("[bench:crab] FAILED (exit 1)");
  assert.deepEqual(finish(1), { code: 1, passed: 2, failed: 1, skipped: 0 });
  assert.ok(lines.some((line) => line.includes("sandboxed Chromium")));
});

test("an unknown failure keeps the exit code without exposing raw output", () => {
  const { write, finish, lines } = capture("smoke");
  write("unrecognized sensitive output");
  assert.equal(finish(3).code, 3);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes("code 3"));
  assert.ok(!lines[0].includes("sensitive"));
});
