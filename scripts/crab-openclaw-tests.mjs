import { spawnSync } from "node:child_process";
import { existsSync, globSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const suites = {
  "src/gateway": [
    "auth-mode-policy",
    "auth-rate-limit",
    "auth-surface-resolution",
    "auth-token-store-ref",
    "auth.redaction",
    "auth",
    "device-auth",
    "gateway-auth-recovery",
    "http-auth-utils",
    "http-auth-utils.paired-device",
    "net",
    "origin-check",
    "server-runtime-config",
    "server-runtime-config.env-warning",
    "tools-invoke-authorization",
    "tools-invoke-http.abort",
    "tools-invoke-http.cron-regression",
  ],
  "src/gateway/server-methods": ["tools-invoke"],
  "src/security": [
    "audit-config-include-perms",
    "audit-config-symlink",
    "audit-exec-safe-bins",
    "audit-exec-sandbox-host",
    "audit-exec-surface",
    "audit-gateway-exposure",
    "audit-gateway-http-auth",
    "audit-gateway-tools-http",
    "audit-gateway",
    "audit-plugins-trust",
    "audit-sandbox-browser",
    "audit-tools-by-sender",
    "dangerous-config-flags",
    "external-content",
    "secret-mask",
    "scan-paths",
  ],
  "src/agents": [
    "agent-tools.read.workspace-mutations",
    "tool-catalog",
    "tool-fs-policy",
    "tool-policy",
    "tool-policy-pipeline",
    "tool-policy-scope",
    "tool-policy.plugin-only-allowlist",
    "gateway-tool-policy",
    "requester-tool-policy",
    "scheduled-tool-policy",
    "provider-tool-policy",
    "sandbox-tool-policy",
    "delegated-tool-policy",
    "embedded-exec-repeat",
    "tool-search.repeatable",
    "embedded-agent-helpers.buildbootstrapcontextfiles",
  ],
  "src/agents/sessions/tools": ["file-mutation-queue", "write"],
  "src/agents/embedded-agent-runner/run": ["retry-budget", "retry-limit"],
  "src/skills/loading": [
    "config-binary",
    "skill-contract",
    "skills",
    "workspace-bundled-allowlist",
    "workspace-precedence",
    "workspace-skill-loader",
    "workspace-skill-prompt-resolution",
  ],
  "src/skills/runtime": [
    "env-overrides",
    "session-snapshot",
    "session-snapshot-content",
    "snapshot-config-fingerprint",
  ],
  "src/llm/utils": ["retry"],
  "src/auto-reply/reply": ["memory-flush-plan"],
  "src/hooks": ["policy"],
  "src/plugins": ["config-state"],
  "src/cli": ["profile"],
  "src/cli/program": ["register.onboard"],
  "src/commands": ["onboard-config", "onboard-hooks"],
};
const files = [
  ...globSync("packages/agent-core/src/**/*.test.ts", {
    cwd: root,
    exclude: ["**/*.live.test.ts", "**/*.e2e.test.ts"],
  }).toSorted(),
  ...Object.entries(suites).flatMap(([dir, names]) =>
    names.map((name) => `${dir}/${name}.test.ts`),
  ),
];
for (const file of files) {
  if (!existsSync(resolve(root, file))) {
    throw new Error(`Missing OpenClaw test file: ${file}`);
  }
}

const result = spawnSync(
  process.execPath,
  ["scripts/run-vitest.mjs", ...files, ...process.argv.slice(2)],
  {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, OPENCLAW_NODE_TEST_PLAN_CONTINUE_ON_FAILURE: "1" },
  },
);
if (result.error) {
  throw result.error;
}
process.exitCode = result.status ?? 1;
