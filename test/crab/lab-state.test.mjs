import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createLab } from "../../scripts/crab-lab/lab.mjs";

async function storage(t) {
  const directory = await mkdtemp(join(tmpdir(), "crab-lab-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test(
  "a run is exclusive, persists across restarts and cannot be cancelled by a stale request",
  { timeout: 15000 },
  async (t) => {
    const directory = await storage(t);
    const lab = await createLab({ directory });
    try {
      for (const request of [
        { suite: "unknown" },
        { suite: "checks", command: "other" },
        { suite: "bench-ui", runs: "20" },
        { suite: "checks", runs: 1 },
      ]) {
        assert.throws(() => lab.run(request), { statusCode: 400 });
      }
      const run = lab.run({ suite: "checks" }).runs[0];
      assert.equal(run.status, "running");
      assert.throws(() => lab.run({ suite: "checks" }), { statusCode: 409 });
      assert.throws(() => lab.cancel({ id: "older-run" }), { statusCode: 409 });
      while (!run.finishedAt) {
        await delay(20, undefined, { signal: t.signal });
      }
      assert.equal(run.status, "passed");
      assert.ok(run.passed > 0);
    } finally {
      await lab.close();
    }
    const reopened = await createLab({ directory });
    const old = reopened.getState().runs[0];
    assert.equal(old.status, "passed");
    assert.ok(old.logs.some((line) => line.includes("median")));
    const next = reopened.run({ suite: "checks" }).runs[0];
    assert.throws(() => reopened.cancel({ id: old.id }), { statusCode: 409 });
    reopened.cancel({ id: next.id });
    await reopened.close();
    const saved = JSON.parse(await readFile(join(directory, "lab", "history.json"), "utf8"));
    assert.deepEqual(
      saved.map((row) => row.status),
      ["cancelled", "passed"],
    );
  },
);

test("charts use measured samples, compare matching runs and ignore unrelated files and invalid rows", async (t) => {
  const directory = await storage(t);
  const report = {
    settings: { version: 1, suite: "ui", runs: 5, warmup: 1 },
    host: { cpu: "fixture", platform: "mac", node: "24", arch: "arm64" },
    startedAt: "2026-01-01T10:00:00Z",
    results: {
      "ui.chat": { samplesMs: [1, 2, 3, 4, 5], medianMs: 200, counts: { modelCalls: 1 } },
    },
    unrelatedField: "fixture-only",
  };
  const save = (name, data) => writeFile(join(directory, name + ".json"), JSON.stringify(data));
  await save("before", report);
  await save("unrelated", { other: true });
  await save("invalid", { ...report, settings: { ...report.settings, runs: 3 } });
  await save("after", {
    ...report,
    startedAt: "2026-01-02T10:00:00Z",
    results: { "ui.chat": { samplesMs: [2, 3, 4, 5, 6], counts: { modelCalls: 1 } } },
  });
  await mkdir(join(directory, "lab"));
  await save("lab/history", [{ suite: "ui", status: "passed", logs: [], passed: "fixture-only" }]);
  const lab = await createLab({ directory });
  const state = lab.getState();
  assert.ok(state.warning);
  assert.equal(state.runs.length, 2);
  assert.equal(state.runs[1].report.results["ui.chat"].medianMs, 3);
  assert.deepEqual(state.runs[0].comparison.regressions, ["ui.chat medianMs"]);
  assert.ok(!JSON.stringify(state).includes("fixture-only"));
  await lab.close();
});
