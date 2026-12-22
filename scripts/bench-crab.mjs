import { readFile } from "node:fs/promises";
import { cpus, loadavg } from "node:os";
import { resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { suites } from "../test/crab/benchmark.mjs";
import {
  emitBenchmarkReport,
  parseBenchmarkInteger,
  runBenchmarkEntrypoint,
} from "./lib/benchmark-harness.mts";
import { readCurrentGitCommit } from "./lib/build-identity.mts";
import { summarizeBenchmarkDistribution } from "./lib/perf-duration-distribution.ts";

const help = `pnpm bench:crab [options]
  --suite all|gateway|business|ui   Select workloads (default all)
  --runs N                         Measured samples per workload (default 5)
  --warmup N                       Discard initial rounds except fresh starts (default 1)
  --output FILE                    Save a JSON report including raw samples
  --json                           Print JSON instead of a table
  --baseline FILE                  Fail on a 20% increase in median or p95 (minimum 5 runs)
  --help                           Show these options`;

export function summarize(samplesMs, runs) {
  if (
    !Array.isArray(samplesMs) ||
    samplesMs.length !== runs ||
    runs < 1 ||
    !samplesMs.every((ms) => Number.isFinite(ms) && ms > 0)
  ) {
    throw new Error("Invalid or incomplete Crab benchmark samples");
  }
  const { min, median, p95, max } = summarizeBenchmarkDistribution(samplesMs);
  return { minMs: min, medianMs: median, p95Ms: runs >= 20 ? p95 : null, maxMs: max };
}

function validateBaseline(report, baseline) {
  if (
    report.settings.runs < 5 ||
    !isDeepStrictEqual(baseline?.settings, report.settings) ||
    !isDeepStrictEqual(baseline?.host, report.host) ||
    !Object.keys(baseline?.results ?? {}).length
  ) {
    throw new Error(
      "Use matching Crab workloads, host, Node version and settings with at least 5 runs",
    );
  }
  for (const row of Object.values(baseline.results)) {
    summarize(row?.samplesMs, report.settings.runs);
  }
}

export function compareReports(report, baseline) {
  validateBaseline(report, baseline);
  if (
    !isDeepStrictEqual(
      Object.keys(baseline.results).toSorted(),
      Object.keys(report.results).toSorted(),
    )
  ) {
    throw new Error("Different Crab workloads in baseline");
  }
  const { runs } = report.settings;
  const changes = {};
  const regressions = [];
  for (const [name, row] of Object.entries(report.results)) {
    const previous = baseline.results[name];
    if (!isDeepStrictEqual(previous?.counts, row.counts)) {
      throw new Error(`Different work counts for ${name}`);
    }
    const before = summarize(previous?.samplesMs, runs);
    const after = summarize(row.samplesMs, runs);
    changes[name] = {};
    for (const metric of ["medianMs", "p95Ms"]) {
      if (before[metric] === null) {
        continue;
      }
      changes[name][metric] = (100 * (after[metric] - before[metric])) / before[metric];
      if (after[metric] >= 1.2 * before[metric]) {
        regressions.push(`${name} ${metric}`);
      }
    }
  }
  return { percentChange: changes, regressions };
}

function render(report) {
  const lines = [
    `Crab   ${report.settings.runs} samples per workload   milliseconds`,
    "Workload                   Min     Median        P95        Max" +
      (report.comparison ? "    Median Δ" : ""),
  ];
  for (const [name, row] of Object.entries(report.results)) {
    const times = [row.minMs, row.medianMs, row.p95Ms, row.maxMs]
      .map((ms) => (ms === null ? "—" : ms.toFixed(2)).padStart(11))
      .join("");
    const delta = report.comparison?.percentChange[name].medianMs;
    lines.push(
      name.padEnd(19) + times + (delta === undefined ? "" : `${delta.toFixed(1)}%`.padStart(12)),
    );
  }
  if (report.settings.runs < 20) {
    lines.push("Use --runs 20 or more for p95.");
  }
  return lines;
}

async function main() {
  const { values } = parseArgs({
    options: {
      suite: { type: "string", default: "all" },
      runs: { type: "string", default: "5" },
      warmup: { type: "string", default: "1" },
      output: { type: "string" },
      baseline: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(help);
    return;
  }
  const suite = values.suite;
  if (suite !== "all" && !Object.hasOwn(suites, suite)) {
    throw new Error("Choose --suite all, gateway, business or ui");
  }
  const runs = parseBenchmarkInteger(values.runs, "--runs", values.baseline ? 5 : 1, 100);
  const warmup = parseBenchmarkInteger(values.warmup, "--warmup", 0, 20);
  if (values.baseline && values.output && resolve(values.baseline) === resolve(values.output)) {
    throw new Error("Use different files for --baseline and --output");
  }
  const baseline = values.baseline
    ? JSON.parse(await readFile(values.baseline, "utf8"))
    : undefined;
  const build = await readFile(new URL("../dist/build-info.json", import.meta.url), "utf8").catch(
    () => {
      throw new Error("Run pnpm build:runtime before benchmarking Crab");
    },
  );
  const { buildId, commit } = JSON.parse(build);
  const report = {
    settings: { version: 1, suite, runs, warmup },
    host: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: cpus()[0]?.model,
    },
    build: { buildId, commit, checkout: readCurrentGitCommit(import.meta.dirname) },
    startedAt: new Date().toISOString(),
    loadBefore: loadavg(),
    results: {},
  };
  if (values.baseline) {
    validateBaseline(report, baseline);
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) {
    process.once(signal, stop);
  }
  try {
    for (const [name, run] of Object.entries(suites)) {
      if (suite === "all" || name === suite) {
        console.error(`[crab] Measuring ${name}...`);
        await run({ runs, warmup, signal: controller.signal }, (workload, samplesMs, counts) => {
          report.results[workload] = { ...summarize(samplesMs, runs), samplesMs, counts };
          console.error(`[crab] Verified ${workload} (${samplesMs.length} samples)`);
        });
      }
    }
    controller.signal.throwIfAborted();
  } finally {
    for (const signal of signals) {
      process.off(signal, stop);
    }
  }
  report.loadAfter = loadavg();
  if (values.baseline) {
    report.comparison = compareReports(report, baseline);
  }
  emitBenchmarkReport(report, values, render);
  if (report.comparison?.regressions.length) {
    throw new Error(`Regression of 20% or more in ${report.comparison.regressions.join(", ")}`);
  }
}

if (import.meta.main) {
  await runBenchmarkEntrypoint("bench:crab", main);
}
