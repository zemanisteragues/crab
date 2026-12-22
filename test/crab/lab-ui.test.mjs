import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLab } from "../../scripts/crab-lab/lab.mjs";
import { startServer } from "../../scripts/crab-lab/server.mjs";
import { launchBrowser } from "./browser.mjs";

test(
  "the dashboard cancels a test run and reopens a failed benchmark from history",
  { timeout: 60_000 },
  async (t) => {
    const failure = "Benchmark failed because the sample count was incomplete.";
    const suites = [
      {
        id: "checks",
        name: "Benchmark checks",
        kind: "test",
        description: "Check reporting",
        total: 4,
      },
      {
        id: "bench-ui",
        name: "Browser chat",
        kind: "benchmark",
        description: "Browser chat",
        total: 1,
      },
    ];
    const history = [];
    const getState = () => ({ suites, runs: history });
    const server = await startServer({
      getState,
      run({ suite, runs }) {
        const failed = suite === "bench-ui";
        history.unshift({
          id: failed ? "def" : "abc",
          suite,
          runs,
          startedAt: Date.now(),
          finishedAt: failed ? Date.now() : null,
          status: failed ? "failed" : "running",
          logs: failed ? [failure] : [],
          passed: 0,
          failed: failed ? 1 : 0,
          skipped: 0,
        });
        return getState();
      },
      cancel({ id }) {
        const run = history.find((item) => item.id === id);
        Object.assign(run, { status: "cancelled", finishedAt: Date.now() });
        return getState();
      },
    });
    t.after(() => server.close());
    const home = await mkdtemp(join(tmpdir(), "crab-lab-ui-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const browser = await launchBrowser({ home });
    try {
      const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block" });
      page.setDefaultTimeout(10_000);
      const button = (name) => page.getByRole("button", { name, exact: true });
      const dialog = page.getByRole("dialog");
      const close = async () => {
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
      };
      await page.goto(server.url).catch(() => assert.fail("Could not open the dashboard"));
      await button("Test suites").click();
      await button("Run Benchmark checks").click();
      await dialog.getByRole("button", { name: "Cancel run" }).click();
      await button("Cancel run").waitFor({ state: "hidden" });
      assert.equal(history[0].suite, "checks");
      assert.equal(history[0].status, "cancelled");
      await close();

      await button("Benchmarks").click();
      await page.getByLabel("Samples per workload").selectOption("20");
      await button("Run Browser chat").click();
      await dialog.getByText(failure).waitFor();
      assert.equal(history.length, 2);
      assert.equal(history[0].suite, "bench-ui");
      assert.equal(history[0].runs, 20);
      await close();
      await button("Run history").click();
      await page.getByLabel("Filter runs").selectOption("failed");
      assert.equal(await button("View run").count(), 1);
      await button("View run").first().click();
      await dialog.getByText(failure).waitFor();
      await close();

      await page.setViewportSize({ width: 390, height: 844 });
      await button("Test suites").click();
      await button("Run Benchmark checks").waitFor();
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        "Test suites overflow the phone viewport",
      );
    } finally {
      await browser.close();
    }
  },
);

test(
  "the browser can reload privately, launch checks and export an imported chart",
  { timeout: 30000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "crab-lab-browser-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const samplesMs = [120, 90, 81, 94, 100];
    await writeFile(
      join(home, "timings.json"),
      JSON.stringify({
        settings: { version: 1, suite: "ui", runs: 5, warmup: 1 },
        host: { cpu: "fixture", platform: "mac", node: "24", arch: "arm64" },
        startedAt: "2026-01-02T10:00:00Z",
        results: { "ui.chat": { samplesMs, counts: { modelCalls: 1 } } },
      }),
    );
    const lab = await createLab({ directory: home });
    const server = await startServer(lab);
    t.after(async () => {
      await server.close();
      await lab.close();
    });
    const browser = await launchBrowser({ home });
    try {
      const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block" });
      page.setDefaultTimeout(8000);
      await page.goto(server.url).catch(() => assert.fail("Could not open the dashboard"));
      const chart = page.getByRole("img", { name: /Latency in milliseconds over 5 samples/ });
      await chart.waitFor();
      assert.ok(!page.url().includes("#"));
      await page.reload();
      await chart.waitFor();
      const button = (name) => page.getByRole("button", { name, exact: true });
      await button("View run").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("Median 94 ms").waitFor();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        button("Save JSON").click(),
      ]);
      const copy = JSON.parse(await readFile(await download.path(), "utf8"));
      assert.deepEqual(copy.results["ui.chat"].samplesMs, samplesMs);
      await button("Close").click();
      await button("Run Benchmark checks").click();
      await dialog.getByText("Passed", { exact: true }).waitFor();
      assert.equal(lab.getState().runs[0].passed, 4);
    } finally {
      await browser.close();
    }
  },
);
