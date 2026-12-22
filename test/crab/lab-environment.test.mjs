import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareTestControlUi } from "../../scripts/lib/prepare-test-control-ui.mts";

await test("gateway setup repairs a stale UI once and rejects a build that leaves it stale", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "crab-ui-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "dist/control-ui"), { recursive: true });
  await mkdir(join(root, "scripts"));
  const manifest = join(root, "dist/build-info.json");
  const index = join(root, "dist/control-ui/index.html");
  const builder = join(root, "scripts/ui.js");
  const prepare = () => prepareTestControlUi(root, { PATH: process.env.PATH }, t.signal);
  const html = (id) => `<html data-openclaw-control-ui-build-id="${id}-${"a".repeat(64)}"></html>`;
  await writeFile(manifest, JSON.stringify({ buildId: "gateway-v1" }));
  await writeFile(index, html("other-checkout"));
  await writeFile(
    builder,
    `const fs = require("node:fs");
     const file = "dist/control-ui/index.html";
     const html = fs.readFileSync(file, "utf8");
     fs.writeFileSync(file, html.replace("other-checkout", process.env.OPENCLAW_CONTROL_UI_BUILD_ID));`,
  );
  assert.equal(await prepare(), 0);
  assert.equal(await readFile(index, "utf8"), html("gateway-v1"));

  await writeFile(builder, "process.exit(1)");
  assert.equal(await prepare(), 0);

  await writeFile(manifest, JSON.stringify({ buildId: "gateway-v2" }));
  assert.equal(await prepare(), 1);
  await writeFile(builder, "");
  await assert.rejects(prepare(), /stale assets for runtime gateway-v2/);
});
