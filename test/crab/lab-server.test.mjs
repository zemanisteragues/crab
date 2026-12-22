import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { startServer } from "../../scripts/crab-lab/server.mjs";

async function fixture(t, handlers = {}) {
  const calls = [];
  const server = await startServer({
    getState: () => ({ active: false }),
    run: (body) => {
      calls.push(["run", body]);
      return { id: "job-1" };
    },
    cancel: (body) => {
      calls.push(["cancel", body]);
      return { stopped: true };
    },
    ...handlers,
  });
  t.after(() => server.close());
  const { origin, hash, hostname } = new URL(server.url);
  assert.equal(hostname, "127.0.0.1");
  assert.ok(/^#[a-f0-9]{64}$/.test(hash));
  const auth = { authorization: `Bearer ${hash.slice(1)}` };
  const post = { ...auth, origin, "content-type": "application/json; charset=utf-8" };

  async function send(path, headers, body) {
    const method = body === undefined ? "GET" : "POST";
    const req = request(origin, { path, method, headers, signal: AbortSignal.timeout(5000) });
    const response = once(req, "response");
    req.end(body);
    const [res] = await response;
    return { status: res.statusCode, headers: res.headers, body: await text(res) };
  }
  return { send, auth, post, calls };
}

test("the dashboard serves only fixed local assets and forbids framing", async (t) => {
  const { send, auth } = await fixture(t);
  for (const [path, type] of [
    ["/", "text/html"],
    ["/app.js", "text/javascript"],
    ["/style.css", "text/css"],
    ["/crab.svg", "image/svg+xml"],
    ["/geist.woff2", "font/woff2"],
  ]) {
    const { status, headers, body } = await send(path);
    assert.equal(status, 200, path);
    assert.equal(headers["content-type"].split(";")[0], type);
    assert.equal(headers["cache-control"], "no-store");
    assert.match(headers["content-security-policy"], /frame-ancestors 'none'/);
    assert.match(headers["content-security-policy"], /script-src 'self';/);
    assert.ok(body.length > 0 && !body.includes(auth.authorization.slice(7)));
  }
  for (const path of ["/server.mjs", "/../server.mjs", "/%2e%2e/server.mjs", "/api/unknown"]) {
    assert.equal((await send(path)).status, 404);
  }
});

test("only this server's token and origin can read state or start and stop jobs", async (t) => {
  const { send, auth, post, calls } = await fixture(t);
  const other = await fixture(t);
  assert.equal((await send("/api/state")).status, 401);
  assert.equal((await send("/api/state", other.auth)).status, 401);
  assert.equal((await send("/api/state", { ...auth, host: "example.invalid" })).status, 403);
  assert.equal((await send("/api/state", { ...auth, origin: other.post.origin })).status, 403);
  assert.equal((await send("/api/run", auth)).status, 405);
  const input = JSON.stringify({ suite: "ui", runs: 2 });
  assert.equal((await send("/api/run", auth, input)).status, 403);
  assert.equal((await send("/api/run", { ...post, ...other.auth }, input)).status, 401);
  assert.equal(
    (await send("/api/cancel", { ...post, origin: other.post.origin }, "{}")).status,
    403,
  );
  assert.deepEqual(calls, []);

  for (const headers of [auth, { ...auth, origin: post.origin }]) {
    const state = await send("/api/state", headers);
    assert.equal(state.status, 200);
    assert.equal(state.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(state.body), { active: false });
  }
  const started = await send("/api/run", post, input);
  assert.equal(started.status, 200);
  assert.deepEqual(JSON.parse(started.body), { id: "job-1" });
  const stopped = await send("/api/cancel", post, started.body);
  assert.equal(stopped.status, 200);
  assert.deepEqual(JSON.parse(stopped.body), { stopped: true });
  assert.deepEqual(calls, [
    ["run", JSON.parse(input)],
    ["cancel", { id: "job-1" }],
  ]);
});

test("only bounded JSON objects reach job callbacks", async (t) => {
  const { send, post, calls } = await fixture(t);
  const plain = { ...post, "content-type": "text/plain" };
  assert.equal((await send("/api/run", plain, "{}")).status, 415);
  for (const body of ["{", "null", "[]", "true"]) {
    assert.equal((await send("/api/run", post, body)).status, 400);
  }
  assert.equal(
    (await send("/api/run", post, JSON.stringify({ suite: "x".repeat(5000) }))).status,
    413,
  );
  assert.deepEqual(calls, []);
});

test("validation and job conflicts are actionable while internal failures stay private", async (t) => {
  const { send, post } = await fixture(t, {
    async run({ suite }) {
      throw Object.assign(new Error(suite), { statusCode: Number(suite) });
    },
  });
  for (const status of [400, 404, 409]) {
    const result = await send("/api/run", post, JSON.stringify({ suite: String(status) }));
    assert.equal(result.status, status);
    assert.deepEqual(JSON.parse(result.body), { error: String(status) });
  }
  const failed = await send("/api/run", post, JSON.stringify({ suite: "internal details" }));
  assert.equal(failed.status, 500);
  assert.ok(!failed.body.includes("internal details"));
});
