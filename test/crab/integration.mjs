import assert from "node:assert/strict";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createCrab } from "./environment.mjs";

test(
  "revoking memory_get blocks the same authenticated read after a gateway restart",
  { timeout: 180_000 },
  async (t) => {
    const crab = await createCrab({ withModel: false, signal: t.signal });
    t.after(async () => {
      await crab.close();
      await assert.rejects(access(crab.home), { code: "ENOENT" });
    });
    const path = "memory/agenda.md";
    const note = join(crab.workspace, path);
    const contents = "Review the draft on Monday";
    await mkdir(join(crab.workspace, "memory"), { recursive: true });
    await writeFile(note, contents);

    const readNote = async (status) => {
      const response = await fetch(`${crab.url}/tools/invoke`, {
        method: "POST",
        headers: { Authorization: `Bearer ${crab.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ tool: "memory_get", args: { path } }),
        redirect: "error",
        signal: AbortSignal.any([t.signal, AbortSignal.timeout(15_000)]),
      });
      assert.equal(response.status, status);
      return response.json();
    };

    const original = await readFile(crab.configPath, "utf8");
    const config = JSON.parse(original);
    config.tools.alsoAllow = [...(config.tools.alsoAllow ?? []), "memory_get"];
    await writeFile(crab.configPath, JSON.stringify(config));
    await crab.start();
    const allowed = await readNote(200);
    assert.equal(allowed.ok, true);
    assert.equal(allowed.result.details.status, "ok");
    assert.equal(allowed.result.details.path, path);
    assert.ok(allowed.result.details.text === contents, "Wrong workspace note");
    await crab.stop();

    await writeFile(crab.configPath, original);
    await crab.start();
    const denied = await readNote(404);
    assert.equal(denied.ok, false);
    assert.equal(denied.error.type, "not_found");
    assert.ok(!JSON.stringify(denied).includes(contents), "Revoked read leaked the note");
    assert.ok((await readFile(note, "utf8")) === contents, "Note changed across restart");
  },
);
