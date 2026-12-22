import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { compareReports, summarize } from "../bench-crab.mjs";
import { runJob } from "./runner.mjs";

const suites = [
  ["node", "Crab suite", "23 smoke, business, integration and browser tests", 23],
  ["smoke", "Smoke test", "Startup, authentication and safe defaults", 1],
  ["business", "Business workflows", "Conversations, files, grants and spending limits", 20],
  ["integration", "Gateway integration", "Permission changes across a restart", 1],
  ["ui", "Browser UI", "Chat delivery and history after reload", 1],
  ["checks", "Benchmark checks", "Timing summaries and regression detection", 4],
  ["openclaw", "OpenClaw regression", "Selected upstream and adapted Vitest suites", null],
  ["bench-all", "All benchmarks", "All seven workloads in sequence", 7],
  ["bench-gateway", "Gateway", "Startup, memory reads and denied tools", 3],
  ["bench-business", "Business CLI", "Chat, 32 receipts and a budget stop", 3],
  ["bench-ui", "Browser chat", "Send a message and wait for a visible reply", 1],
].map(([id, name, description, total]) => ({
  id,
  name,
  description,
  total,
  kind: id.startsWith("bench-") ? "benchmark" : "test",
}));

const limit = 30;
const maxLines = 120;
const workloads = {
  gateway: ["gateway.start", "gateway.memoryRead", "gateway.deniedTool"],
  business: ["cli.chat", "cli.receipts", "cli.budgetStop"],
  ui: ["ui.chat"],
};
workloads.all = Object.values(workloads).flat();

function normalizeReport(data) {
  const { settings, host, results } = data;
  const suite = suites.find((item) => item.id === `bench-${settings.suite}`);
  if (
    settings.version !== 1 ||
    typeof settings.suite !== "string" ||
    !suite ||
    !Number.isInteger(settings.runs) ||
    settings.runs < 1 ||
    settings.runs > 100 ||
    !Number.isInteger(settings.warmup) ||
    settings.warmup < 0 ||
    settings.warmup > 20 ||
    typeof data.startedAt !== "string" ||
    !Number.isFinite(Date.parse(data.startedAt))
  ) {
    throw new Error("Invalid benchmark report");
  }
  const report = {
    settings: { version: 1, suite: settings.suite, runs: settings.runs, warmup: settings.warmup },
    host: Object.fromEntries(
      ["node", "platform", "arch", "cpu"].map((key) => [key, String(host[key] ?? "").slice(0, 80)]),
    ),
    startedAt: data.startedAt,
    results: {},
  };
  for (const [name, row] of Object.entries(results)) {
    if (!workloads[settings.suite].includes(name)) {
      throw new Error("Unknown workload");
    }
    const counts =
      row.counts &&
      Object.fromEntries(
        ["modelCalls", "toolCalls", "reportedTokens"]
          .filter((key) => Number.isSafeInteger(row.counts[key]))
          .map((key) => [key, row.counts[key]]),
      );
    report.results[name] = {
      ...summarize(row.samplesMs, settings.runs),
      samplesMs: row.samplesMs,
      counts,
    };
  }
  if (Object.keys(report.results).length !== suite.total) {
    throw new Error("Incomplete benchmark report");
  }
  return report;
}

function restore(row) {
  const suite = suites.find((item) => item.id === row?.suite);
  if (
    !suite ||
    typeof row.id !== "string" ||
    !/^[\da-f-]{36}$/u.test(row.id) ||
    !["passed", "failed", "cancelled"].includes(row.status) ||
    ![row.startedAt, row.finishedAt, row.passed, row.failed, row.skipped].every(
      Number.isSafeInteger,
    ) ||
    !Array.isArray(row.logs) ||
    !row.logs.every((line) => typeof line === "string") ||
    (suite.kind === "benchmark" && ![1, 5, 20].includes(row.runs))
  ) {
    throw new Error("Invalid history entry");
  }
  const { id, status, startedAt, finishedAt, passed, failed, skipped, code } = row;
  const result = {
    id,
    suite: suite.id,
    status,
    startedAt,
    finishedAt,
    passed,
    failed,
    skipped,
    logs: row.logs.slice(-maxLines).map((line) => line.slice(0, 700)),
  };
  if (Number.isInteger(code)) {
    result.code = code;
  }
  if (suite.kind === "benchmark") {
    result.runs = row.runs;
    if (row.report) {
      result.report = normalizeReport(row.report);
    }
  }
  return result;
}

async function readJson(path, maxBytes) {
  const file = await lstat(path);
  if (!file.isFile() || file.size > maxBytes) {
    throw new Error("Invalid report file");
  }
  return JSON.parse(await readFile(path, "utf8"));
}

async function loadReports(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const reports = [];
  for (const file of entries
    .filter((item) => item.isFile() && item.name.endsWith(".json"))
    .slice(0, 100)) {
    try {
      const report = normalizeReport(await readJson(join(directory, file.name), 256_000));
      reports.push({
        id: randomUUID(),
        suite: `bench-${report.settings.suite}`,
        status: "imported",
        startedAt: Date.parse(report.startedAt),
        finishedAt: null,
        logs: [],
        report,
        runs: report.settings.runs,
      });
    } catch {
      continue;
    }
  }
  return reports;
}

function problem(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}

export async function createLab({
  directory = resolve(import.meta.dirname, "../../.artifacts/crab"),
} = {}) {
  const history = join(directory, "lab", "history.json");
  let warning;
  const saved = [];
  try {
    const data = await readJson(history, 4_000_000);
    for (const row of data.slice(0, limit)) {
      try {
        saved.push(restore(row));
      } catch {
        warning = "Some saved runs could not be loaded.";
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      warning = "Some saved runs could not be loaded.";
    }
  }
  const runs = [...saved, ...(await loadReports(directory))]
    .toSorted((a, b) => b.startedAt - a.startedAt)
    .slice(0, limit);
  let active;
  let closed = false;

  function compare(entry) {
    if (!entry.report || entry.status === "cancelled" || entry.report.settings.runs < 5) {
      return;
    }
    for (const older of runs) {
      if (
        older.startedAt >= entry.startedAt ||
        !older.report ||
        older.status === "cancelled" ||
        older.suite !== entry.suite
      ) {
        continue;
      }
      try {
        entry.comparison = compareReports(entry.report, older.report);
        entry.comparison.startedAt = older.startedAt;
        return;
      } catch {
        continue;
      }
    }
  }
  runs.forEach(compare);

  function getState() {
    return { suites, runs, warning, node: process.version };
  }

  async function execute(entry, signal) {
    const onLine = (line) => {
      entry.logs.push(line.slice(0, 700));
      if (entry.logs.length > maxLines) {
        entry.logs.shift();
      }
    };
    const onProgress = ({ passed, failed, skipped }) =>
      Object.assign(entry, { passed, failed, skipped });
    try {
      const result = await runJob({
        suite: entry.suite,
        runs: entry.runs,
        signal,
        onProgress,
        onLine,
      });
      onProgress(result);
      entry.code = result.code;
      if (result.report) {
        entry.report = normalizeReport(result.report);
        compare(entry);
      }
      entry.status = result.code === 0 && result.passed > 0 && !result.failed ? "passed" : "failed";
      if (result.code === 0 && result.passed === 0) {
        onLine("No completed checks were reported.");
      }
      if (result.code === 124) {
        onLine("The run exceeded its time limit.");
      }
    } catch {
      entry.status = "failed";
      onLine("The runner did not complete. Check the runtime build and local test dependencies.");
    }
    if (signal.aborted) {
      entry.status = "cancelled";
    }
    entry.finishedAt = Date.now();
    const temporary = `${history}.${entry.id}`;
    try {
      await mkdir(join(directory, "lab"), { recursive: true, mode: 0o700 });
      await writeFile(temporary, JSON.stringify(runs.filter((row) => row.status !== "imported")), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporary, history);
    } catch {
      warning = "Could not save history. New runs are available until the dashboard closes.";
    } finally {
      active = undefined;
    }
  }

  function run(body) {
    if (active || closed) {
      problem(409, "Wait for the current run to finish.");
    }
    const suite = suites.find((s) => s.id === body.suite);
    if (
      !suite ||
      Object.keys(body).some((key) => !["suite", "runs"].includes(key)) ||
      (suite.kind === "benchmark" ? ![1, 5, 20].includes(body.runs) : body.runs !== undefined)
    ) {
      problem(400, "Choose a listed suite and a supported sample count.");
    }
    const entry = {
      id: randomUUID(),
      suite: suite.id,
      runs: body.runs,
      startedAt: Date.now(),
      finishedAt: null,
      status: "running",
      logs: [],
      passed: 0,
      failed: 0,
      skipped: 0,
    };
    runs.unshift(entry);
    runs.splice(limit);
    const controller = new AbortController();
    active = { entry, controller, done: execute(entry, controller.signal) };
    return getState();
  }

  function cancel({ id }) {
    if (!active || active.entry.id !== id || active.entry.finishedAt) {
      problem(409, "That run is no longer active.");
    }
    active.entry.status = "cancelling";
    active.controller.abort();
    return getState();
  }

  async function close() {
    closed = true;
    active?.controller.abort();
    await active?.done;
  }
  return { getState, run, cancel, close };
}
