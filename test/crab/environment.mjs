import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { prepareTestControlUi } from "../../scripts/lib/prepare-test-control-ui.mts";
import { startModel } from "./model.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const launcher = join(root, "crab.mjs");
const localNode = join(root, ".local/node_modules/.bin/node");
const run = promisify(execFile);

function cliFailureResult(error) {
  const { code, signal, stdout, stderr } = error ?? {};
  if (Number.isInteger(code)) {
    return { code, stdout, stderr };
  }
  throw new Error(`Test CLI failed to run (${signal ?? code ?? "unknown error"})`);
}

async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve) => {
    listener.close(resolve);
  });
  return port;
}

async function waitForGateway(child, url, signal) {
  const deadline = AbortSignal.timeout(60_000);
  const ready = signal ? AbortSignal.any([signal, deadline]) : deadline;
  while (true) {
    ready.throwIfAborted();
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Test gateway exited before readiness");
    }
    const response = await fetch(`${url}/readyz`, {
      redirect: "error",
      signal: AbortSignal.any([ready, AbortSignal.timeout(2_000)]),
    }).catch(() => undefined);
    await response?.body?.cancel();
    if (response?.ok) {
      return;
    }
    await delay(250, undefined, { signal: ready });
  }
}

export async function createCrab({ replies, withModel = true, signal } = {}) {
  if (!existsSync(join(root, "dist/entry.js"))) {
    throw new Error("Build Crab with pnpm build:runtime before running the test environment");
  }
  const node = existsSync(localNode) ? localNode : process.execPath;
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const token = randomBytes(32).toString("hex");
  const home = await mkdtemp(join(tmpdir(), "crab-node-test-"));
  const state = join(home, ".openclaw-crab");
  const workspace = join(state, "workspace");
  const configPath = join(state, "openclaw.json");
  const baseEnv = {
    HOME: home,
    USERPROFILE: home,
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    NO_COLOR: "1",
  };
  const env = {
    ...baseEnv,
    OPENCLAW_GATEWAY_TOKEN: token,
    OPENCLAW_DISABLE_BONJOUR: "1",
    OPENCLAW_CONFIG_PATH: join(home, "wrong-profile.json"),
    OPENCLAW_STATE_DIR: join(home, "wrong-profile"),
    OPENCLAW_WORKSPACE_DIR: join(home, "wrong-workspace"),
  };
  let gateway;
  let model;
  let closing;

  async function cli(...args) {
    if (closing) {
      throw new Error("Test environment already closed");
    }
    signal?.throwIfAborted();
    const result = await run(node, [launcher, ...args], {
      cwd: home,
      env,
      timeout: 90_000,
      killSignal: "SIGKILL",
      signal,
      maxBuffer: 8 * 1024 * 1024,
    }).catch(cliFailureResult);
    const { stdout, stderr, code = 0 } = result;
    if (stdout.includes(token) || stderr.includes(token)) {
      throw new Error("Gateway token appeared in CLI output");
    }
    return { stdout, stderr, code };
  }

  async function stop() {
    const child = gateway;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    const exit = once(child, "exit");
    child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 15_000);
    try {
      await exit;
    } finally {
      clearTimeout(force);
    }
  }

  async function start() {
    signal?.throwIfAborted();
    const code = await prepareTestControlUi(
      root,
      { ...baseEnv, OPENCLAW_BUILD_ALL_NO_PNPM: "1" },
      signal,
    );
    signal?.throwIfAborted();
    if (code !== 0) {
      throw new Error(`Crab Control UI build failed (exit ${code}). Run pnpm build:runtime.`);
    }
    if (closing || (gateway && gateway.exitCode === null && gateway.signalCode === null)) {
      throw new Error("Test environment closed or gateway already running");
    }
    const started = performance.now();
    gateway = spawn(node, [launcher, "gateway", "run"], { cwd: home, env, stdio: "ignore" });
    await once(gateway, "spawn");
    try {
      await waitForGateway(gateway, url, signal);
      return { startupMs: performance.now() - started };
    } catch (error) {
      await stop();
      throw error;
    }
  }

  async function cleanup() {
    try {
      await stop();
    } finally {
      try {
        await model?.close();
      } finally {
        await rm(home, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  }

  function close() {
    closing ??= cleanup();
    return closing;
  }

  try {
    const setup = await cli(
      "onboard",
      "--non-interactive",
      "--accept-risk",
      "--mode",
      "local",
      "--gateway-port",
      String(port),
      "--auth-choice",
      "skip",
      "--no-install-daemon",
      "--skip-channels",
      "--skip-skills",
      "--skip-search",
      "--skip-health",
      "--skip-ui",
      "--json",
    );
    if (setup.code !== 0) {
      throw new Error(
        `Crab onboarding failed (exit ${setup.code}). Check Node and run pnpm build:runtime.`,
      );
    }
    const source = await readFile(configPath, "utf8");
    if (source.includes(token)) {
      throw new Error("Gateway token persisted during onboarding");
    }
    if (withModel) {
      model = await startModel({ token, replies });
      const config = JSON.parse(source);
      config.models = {
        mode: "replace",
        providers: {
          fixture: {
            baseUrl: model.baseUrl,
            api: "openai-completions",
            apiKey: "local-fixture-only",
            models: [
              { id: "test-chat", name: "Local Test Chat", contextWindow: 200000, maxTokens: 4096 },
            ],
          },
        },
      };
      config.agents.defaults.model = { primary: "fixture/test-chat" };
      await writeFile(configPath, JSON.stringify(config, null, 2));
    }
    return { home, workspace, configPath, url, token, model, cli, start, stop, close };
  } catch (error) {
    await close();
    throw error;
  }
}
