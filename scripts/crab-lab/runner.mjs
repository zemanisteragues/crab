import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { runManagedCommand } from "../lib/managed-child-process.mts";

const root = resolve(import.meta.dirname, "../..");
const smoke = ["test/crab.smoke.mjs"];
const integration = ["test/crab/integration.mjs"];
const business = ["test/crab/business.mjs", "test/crab/business/*.mjs"];
const ui = ["test/crab/ui.mjs"];
const tests = {
  smoke,
  integration,
  business,
  ui,
  node: [...smoke, ...integration, ...business, ...ui],
  checks: ["test/crab/benchmark.test.mjs"],
};
const benchmarks = new Set(["bench-all", "bench-gateway", "bench-business", "bench-ui"]);

function command(suite, runs) {
  if (typeof suite === "string" && Object.hasOwn(tests, suite)) {
    return ["--test", "--test-reporter=spec", "--test-concurrency=1", ...tests[suite]];
  }
  if (suite === "openclaw") {
    return ["scripts/crab-openclaw-tests.mjs", "--maxWorkers=1"];
  }
  if (!benchmarks.has(suite)) {
    throw new Error("Unknown Crab suite");
  }
  if (![1, 5, 20].includes(runs)) {
    throw new Error("Benchmark runs must be 1, 5 or 20");
  }
  return ["scripts/bench-crab.mjs", "--suite", suite.slice(6), "--runs", String(runs)];
}

function childEnvironment(home) {
  const env = {
    PATH: [dirname(process.execPath), join(root, ".local/node_modules/.bin"), process.env.PATH]
      .filter(Boolean)
      .join(delimiter),
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    NO_COLOR: "1",
  };
  for (const key of [
    "SystemRoot",
    "CHROME_BIN",
    "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH",
    "PLAYWRIGHT_BROWSERS_PATH",
  ]) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }
  const browserCache = {
    darwin: join(homedir(), "Library/Caches"),
    linux: process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
    win32: process.env.LOCALAPPDATA,
  }[process.platform];
  if (!env.PLAYWRIGHT_BROWSERS_PATH && browserCache) {
    env.PLAYWRIGHT_BROWSERS_PATH = join(browserCache, "ms-playwright");
  }
  return env;
}

function safeLine(line, home) {
  return line
    .replaceAll(home, "<temp>")
    .replaceAll(root, ".")
    .replace(
      /(?:<temp>|\/(?:private\/)?(?:tmp|var\/folders)|[A-Z]:\\[^\s]*?\\Temp)[/\\][^\s]*/giu,
      "<temp>",
    )
    .replace(
      /(?:bearer\s+|(?:token|password|api[_-]?key|secret|authorization|cookie|prompt|message|request body|response body)["']?\s*[:=]).*/iu,
      "[redacted]",
    )
    .replace(/\b(?:sk-[\w-]{12,}|[a-f\d]{32,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/giu, "[redacted]")
    .slice(0, 500);
}

export function createJobReporter({ suite, home, onLine, onProgress }) {
  const counts = { passed: 0, failed: 0, skipped: 0 };
  let previous = { ...counts };
  let summary = false;
  let reason;
  let failedCase;
  function write(raw) {
    const line = stripVTControlCharacters(raw)
      .replace(/[\p{Cc}\p{Cf}]/gu, "")
      .trim();
    if (
      /^(?:\w*Error(?: \[[\w_]+\])?:|Run pnpm |Build Crab |Crab onboarding failed|Could not |Missing |Unexpected |Wrong |Invalid |Lost checkpoint|Incorrect receipt|The agent did not |Expected values )/u.test(
        line,
      )
    ) {
      reason = safeLine(line, home)
        .replace(/"[^"]*"|'[^']*'/gu, "…")
        .slice(0, 200);
      onLine?.(reason);
      return;
    }
    if (/^(?:FAIL\s|\[bench:crab\] FAILED)/u.test(line) || (summary && line.startsWith("✖ "))) {
      if (line.startsWith("FAIL ")) {
        failedCase = safeLine(line, home);
      }
      onLine?.(safeLine(line, home));
      return;
    }
    let outcome;
    if (suite === "openclaw") {
      const record = /^([✓×↓])\s+\|/u.exec(line);
      if (record) {
        outcome = { "✓": "passed", "×": "failed", "↓": "skipped" }[record[1]];
      } else if (/^Tests\s+\d/u.test(line)) {
        for (const key of Object.keys(counts)) {
          counts[key] =
            previous[key] + Number(line.match(new RegExp(`(\\d+) ${key}\\b`, "u"))?.[1] ?? 0);
        }
        previous = { ...counts };
        onProgress?.({ ...counts });
      } else if (!/^(?:Test Files\s+\d|\[test\] |\[build-all\] |Duration\s+\d)/u.test(line)) {
        return;
      }
    } else if (benchmarks.has(suite)) {
      if (/^\[crab\] Verified [\w.]+ \(\d+ samples\)$/u.test(line)) {
        outcome = "passed";
      } else if (
        !/^(?:\[crab\] Measuring |Crab\s+\d|Workload\s+Min|(?:gateway|cli|ui)\.\w+\s+\d)/u.test(
          line,
        )
      ) {
        return;
      }
    } else if (/^ℹ (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) \d/u.test(line)) {
      summary = true;
    } else if (!summary && /^[✔✖﹣] /u.test(line)) {
      outcome = /# TODO\b/u.test(line)
        ? "skipped"
        : { "✔": "passed", "✖": "failed", "﹣": "skipped" }[line[0]];
    } else {
      return;
    }
    if (outcome) {
      if (outcome === "failed") {
        failedCase = safeLine(line, home);
        reason = undefined;
      }
      counts[outcome]++;
      onProgress?.({ ...counts });
    }
    onLine?.(safeLine(line, home));
  }
  function finish(code) {
    if (code === 130) {
      onLine?.("Run cancelled.");
    } else if (code !== 0 && code !== 124) {
      if (benchmarks.has(suite)) {
        counts.failed++;
        onProgress?.({ ...counts });
      }
      if (suite === "openclaw" && failedCase) {
        onLine?.(`Failed case: ${failedCase}`);
        if (reason) {
          onLine?.(reason);
        }
      }
      if (!reason) {
        onLine?.(`The runner exited with code ${code}. No further diagnostic was available.`);
      }
    }
    return { code, ...counts };
  }
  return { write, finish };
}

export async function runJob({ suite, runs = 1, signal, onLine, onProgress }) {
  const args = command(suite, runs);
  const home = await mkdtemp(
    join(process.platform === "darwin" ? "/private/tmp" : tmpdir(), "cl-"),
  );
  const reportPath = join(home, "benchmark.json");
  const { write, finish } = createJobReporter({ suite, home, onLine, onProgress });
  try {
    if (benchmarks.has(suite)) {
      args.push("--output", reportPath);
    }
    const code = await runManagedCommand({
      bin: process.execPath,
      args,
      cwd: root,
      env: childEnvironment(home),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      signal,
      timeoutMs: 45 * 60_000,
      requireProcessTreeExit: process.platform !== "win32",
      timeoutForceKillOnLeaderExit: true,
      onReady({ stdout, stderr }) {
        for (const input of [stdout, stderr]) {
          createInterface({ input, crlfDelay: Infinity }).on("line", (line) => {
            if (!signal?.aborted) {
              write(line);
            }
          });
        }
      },
    });
    const result = finish(code);
    if (code === 0 && benchmarks.has(suite)) {
      result.report = JSON.parse(await readFile(reportPath, "utf8"));
    }
    return result;
  } catch (error) {
    if (error?.code === "ABORT_ERR" || (signal?.aborted && signal.reason === error)) {
      return finish(130);
    }
    if (error?.code === "ETIMEDOUT") {
      return finish(124);
    }
    throw new Error("Could not complete the local test job", { cause: error });
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
