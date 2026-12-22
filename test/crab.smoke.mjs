import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { test } from "node:test";
import { createCrab } from "./crab/environment.mjs";

test(
  "Crab starts a separate, authenticated local gateway with restricted tools",
  { timeout: 180_000 },
  async (t) => {
    const crab = await createCrab({ withModel: false, signal: t.signal });
    t.after(() => crab.close());

    const profile = await crab.cli("--profile", "default", "config", "file");
    assert.notEqual(profile.code, 0);
    assert.match(profile.stderr, /dedicated profile/);
    const unsafe = await crab.cli("gateway", "run", "--auth", "none");
    assert.notEqual(unsafe.code, 0);
    assert.match(unsafe.stderr, /Invalid --auth/);

    const cfg = JSON.parse(await readFile(crab.configPath, "utf8"));
    assert.equal(cfg.gateway.bind, "loopback");
    assert.equal(cfg.gateway.auth.mode, "token");
    assert.equal(cfg.gateway.auth.token.source, "env");
    assert.equal(cfg.tools.profile, "minimal");
    assert.equal(cfg.agents.defaults.workspace, crab.workspace);
    assert.equal(cfg.hooks.internal.entries["session-memory"].enabled, false);
    assert.equal(cfg.browser.enabled, false);
    assert.equal(cfg.update.checkOnStart, false);
    assert.equal(cfg.cron.enabled, false);
    assert.equal(cfg.discovery.mdns.mode, "off");
    if (process.platform !== "win32") {
      assert.equal((await stat(crab.configPath)).mode & 0o077, 0);
    }
    const audit = await crab.cli("security", "audit", "--json");
    assert.equal(audit.code, 0);
    assert.equal(JSON.parse(audit.stdout).summary.critical, 0);
    const result = await crab.cli("secrets", "audit", "--check", "--json");
    assert.equal(result.code, 0);
    const secrets = JSON.parse(result.stdout);
    assert.equal(secrets.status, "clean");
    assert.equal(secrets.summary.plaintextCount, 0);
    assert.equal(secrets.summary.unresolvedRefCount, 0);

    await crab.start();
    async function invoke(authenticated) {
      const response = await fetch(crab.url + "/tools/invoke", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(authenticated ? { Authorization: "Bearer " + crab.token } : {}),
        },
        body: JSON.stringify({ tool: "sessions_list", args: {} }),
        redirect: "error",
        signal: AbortSignal.any([t.signal, AbortSignal.timeout(10_000)]),
      });
      await response.body?.cancel();
      return response.status;
    }
    assert.equal(await invoke(false), 401);
    assert.equal(await invoke(true), 404);
  },
);
