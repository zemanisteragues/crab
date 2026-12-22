import fs from "node:fs";
import path from "node:path";
import { runManagedCommand } from "./managed-child-process.mts";

export async function prepareTestControlUi(
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<number> {
  const { registerToolingTsx } = await import("./tsx-cli-shim.mjs");
  signal?.throwIfAborted();
  await registerToolingTsx();
  signal?.throwIfAborted();
  const [{ inspectControlUiRootAssets }, { normalizeControlUiBuildInfo }] = await Promise.all([
    import("../../src/infra/control-ui-assets.ts"),
    import("../../ui/src/build-info-normalizers.ts"),
  ]);
  signal?.throwIfAborted();
  const buildInfoPath = path.join(cwd, "dist/build-info.json");
  const buildId = fs.existsSync(buildInfoPath)
    ? normalizeControlUiBuildInfo(JSON.parse(fs.readFileSync(buildInfoPath, "utf8"))).buildId
    : null;
  const uiRoot = path.join(cwd, "dist/control-ui");
  if (inspectControlUiRootAssets(uiRoot, buildId).kind === "ready") {
    return 0;
  }
  console.error("[test] preparing matching Control UI assets for the test runtime");
  const code = await runManagedCommand({
    bin: process.execPath,
    args: ["scripts/ui.js", "build"],
    cwd,
    stdio: ["ignore", 2, "inherit"],
    env: { ...env, ...(buildId ? { OPENCLAW_CONTROL_UI_BUILD_ID: buildId } : {}) },
    signal,
  });
  if (code !== 0) {
    return code;
  }
  const health = inspectControlUiRootAssets(uiRoot, buildId);
  if (health.kind !== "ready") {
    throw new Error(`Control UI setup left ${health.kind} assets for runtime ${buildId}`);
  }
  return 0;
}
