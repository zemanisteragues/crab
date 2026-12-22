#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const state = join(homedir(), ".openclaw-crab");

if (args.length === 1 && ["--version", "-v", "-V"].includes(args[0])) {
  const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  console.log(`Crab (OpenClaw ${version})`);
} else if (args.length === 0 || (args.length === 1 && ["--help", "-h"].includes(args[0]))) {
  console.log(`Crab 🦀
A local-first OpenClaw fork. Tool access and memory writes require opt-in.

  crab onboard             Configure a provider and gateway
  crab security audit      Review permissions and exposure
  crab gateway run         Start the authenticated gateway
  crab help                List inherited OpenClaw commands

Profile directory  ${state}
Build the runtime with pnpm build:runtime before first use.`);
} else if (
  args.some((arg) => arg === "--dev" || arg === "--profile" || arg.startsWith("--profile="))
) {
  console.error("Crab uses a dedicated profile. Omit --profile and --dev.");
  process.exitCode = 1;
} else if (!existsSync(new URL("./dist/entry.js", import.meta.url))) {
  console.error("Crab needs its runtime. Run pnpm build:runtime in the repository first.");
  process.exitCode = 1;
} else {
  for (const key of [
    "OPENCLAW_HOME",
    "OPENCLAW_WORKSPACE_DIR",
    "OPENCLAW_OAUTH_DIR",
    "OPENCLAW_AGENT_DIR",
    "OPENCLAW_GATEWAY_PORT",
    "OPENCLAW_GATEWAY_URL",
    "OPENCLAW_CONTAINER",
  ]) {
    delete process.env[key];
  }
  Object.assign(process.env, {
    OPENCLAW_PROFILE: "crab",
    OPENCLAW_STATE_DIR: state,
    OPENCLAW_CONFIG_PATH: join(state, "openclaw.json"),
    OPENCLAW_NO_AUTO_UPDATE: "1",
    OPENCLAW_DISABLE_CRON_HOST_EXECUTION: "1",
  });
  process.argv[1] = fileURLToPath(new URL("./openclaw.mjs", import.meta.url));
  await import("./openclaw.mjs");
}
