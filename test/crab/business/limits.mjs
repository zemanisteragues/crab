import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { businessCrab, runTurn } from "../turn.mjs";

function expectSuccess(turn, text, toolCount) {
  assert.equal(turn.code, 0);
  assert.equal(turn.body.meta.toolSummary.calls, toolCount);
  assert.equal(turn.body.meta.toolSummary.failures, 0);
  assert.equal(turn.body.payloads.length, 1);
  assert.ok(turn.body.payloads[0].text === text, "Missing the completed report");
}

test(
  "cached input is counted once and a paid final answer is kept across the token threshold",
  { timeout: 120_000 },
  async (t) => {
    const answer = "Dock 8 is open.";
    const crab = await businessCrab(
      t,
      [{ tool: "read", arguments: { path: "dock.txt" }, tokens: 99_999, cached: 80_000 }, answer],
      { allow: ["read"] },
    );
    await writeFile(join(crab.workspace, "dock.txt"), "Dock 8 / open");
    const turn = await runTurn(crab, "Is the dock open?", 2);
    expectSuccess(turn, answer, 1);
    assert.ok(
      turn.requests[1].messages.at(-1).content.includes("Dock 8 / open"),
      "Missing the dock status",
    );
    const { usage } = turn.body.meta.agentMeta;
    assert.equal(usage.cacheRead, 80_000);
    assert.equal(usage.total, 100_099);
  },
);

test(
  "a follow-up can resume from a saved checkpoint after a budget stop without repeating the write",
  { timeout: 180_000 },
  async (t) => {
    const session = { sessionKey: "dispatch-checkpoint" };
    const path = "dispatch.txt";
    const receipt = "Completed order 314";
    const answer = "Order 314 has already been processed.";
    const crab = await businessCrab(
      t,
      [
        { tool: "write", arguments: { path, content: receipt }, tokens: 100_000 },
        { tool: "read", arguments: { path } },
        answer,
      ],
      { allow: ["read", "write"] },
    );
    const first = await runTurn(crab, "Record order 314 as completed.", 1, session);
    assert.notEqual(first.code, 0);
    assert.equal(first.body.meta.error.code, "run_budget_exhausted");
    assert.equal(first.body.payloads[0].isError, true);
    const file = join(crab.workspace, path);
    assert.ok((await readFile(file, "utf8")) === receipt, "Checkpoint missing at stop");
    const resumed = await runTurn(
      crab,
      "Check the saved receipt before doing anything else.",
      2,
      session,
    );
    expectSuccess(resumed, answer, 1);
    assert.deepEqual(resumed.body.meta.toolSummary.tools, ["read"]);
    assert.ok(
      resumed.requests[1].messages.at(-1).content.includes(receipt),
      "Saved receipt not returned",
    );
    assert.equal(resumed.body.meta.agentMeta.usage.total, 200);
    assert.ok((await readFile(file, "utf8")) === receipt, "Checkpoint modified during recovery");
  },
);

test(
  "an authorized batch of exactly 32 receipts is saved in full and reported once",
  { timeout: 120_000 },
  async (t) => {
    const batch = Array.from({ length: 32 }, (_, index) => ({
      tool: "write",
      arguments: { path: `receipts/${index + 1}.txt`, content: `Invoice ${index + 1} paid` },
    }));
    const answer = "All 32 receipts are ready.";
    const crab = await businessCrab(t, [{ batch }, answer], { allow: ["write"] });
    const dir = join(crab.workspace, "receipts");
    await mkdir(dir);
    const turn = await runTurn(
      crab,
      "Save a separate receipt for each of the 32 paid invoices.",
      2,
    );
    const results = turn.requests[1].messages.filter(({ role }) => role === "tool");
    assert.equal(
      new Set(results.map((message) => message.tool_call_id)).size,
      32,
      "Missing tool confirmations",
    );
    const saved = new Set(await readdir(dir));
    const missing = batch.flatMap((_, index) => (saved.has(`${index + 1}.txt`) ? [] : [index + 1]));
    assert.deepEqual(missing, [], "Missing receipts");
    assert.equal(saved.size, 32);
    expectSuccess(turn, answer, 32);
    for (let number = 1; number <= 32; number++) {
      const receipt = await readFile(join(dir, `${number}.txt`), "utf8");
      assert.ok(receipt === `Invoice ${number} paid`, `Missing or incorrect receipt ${number}`);
    }
  },
);

test(
  "a report can finish on the twelfth model request after eleven different source lookups",
  { timeout: 120_000 },
  async (t) => {
    const lookups = Array.from({ length: 11 }, (_, index) => ({
      tool: "read",
      arguments: { path: "shipments.txt", offset: index + 1, limit: 1 },
    }));
    const crab = await businessCrab(
      t,
      [
        ...lookups,
        ({ messages }) => {
          const counts = messages
            .filter(({ role }) => role === "tool")
            .map(({ content }) => Number(content.match(/(\d+) cartons/)?.[1]));
          return `Total of ${counts.reduce((sum, count) => sum + count, 0)} cartons.`;
        },
      ],
      { allow: ["read"] },
    );
    const counts = [5, 14, 3, 2, 10, 7, 4, 8, 2, 5, 6];
    await writeFile(
      join(crab.workspace, "shipments.txt"),
      counts.map((n) => `${n} cartons`).join("\n"),
    );
    const turn = await runTurn(
      crab,
      "Check the 11 shipments one by one and total their cartons.",
      12,
    );
    expectSuccess(turn, "Total of 66 cartons.", 11);
  },
);
