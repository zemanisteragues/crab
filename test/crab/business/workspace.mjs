import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { businessCrab, runTurn } from "../turn.mjs";

function toolResult(request) {
  const last = request.messages.at(-1);
  assert.ok(last?.role === "tool" && typeof last.content === "string", "Missing tool result");
  return last.content;
}

function expectTurn({ code, body }, answer, calls, failures) {
  assert.equal(code, 0);
  assert.equal(body.meta.toolSummary.calls, calls);
  assert.equal(body.meta.toolSummary.failures, failures);
  assert.ok(body.payloads[0].text === answer, "The user did not receive the expected outcome");
}

async function expectBytes(file, expected) {
  assert.ok((await readFile(file)).equals(Buffer.from(expected)), "Unexpected file contents");
}

test(
  "read inventory and save a restock report derived from the returned counts",
  { timeout: 120_000 },
  async (t) => {
    const source = "item,on_hand,target\nGloves,7,25\nTape,30,20\n";
    const answer = "Restock report saved.";
    const crab = await businessCrab(
      t,
      [
        { tool: "read", arguments: { path: "inventory.csv" } },
        (request) => {
          const orders = [];
          for (const [, item, count, target] of toolResult(request).matchAll(
            /^([A-Za-z]+),(\d+),(\d+)$/gm,
          )) {
            const shortage = Number(target) - Number(count);
            if (shortage > 0) {
              orders.push(`${item},${shortage}`);
            }
          }
          return {
            tool: "write",
            arguments: {
              path: "reports/restock.csv",
              content: `item,order\n${orders.join("\n")}\n`,
            },
          };
        },
        answer,
      ],
      { allow: ["read", "write"] },
    );
    const inventory = join(crab.workspace, "inventory.csv");
    await writeFile(inventory, source);

    const turn = await runTurn(
      crab,
      "Read inventory.csv and save shortages in reports/restock.csv.",
      3,
    );
    expectTurn(turn, answer, 2, 0);
    assert.ok(
      toolResult(turn.requests[1]).includes(source.trim()),
      "The model did not receive both inventory rows",
    );
    await expectBytes(join(crab.workspace, "reports/restock.csv"), "item,order\nGloves,18\n");
    await expectBytes(inventory, source);
  },
);

test(
  "an ambiguous edit is rejected before a targeted order update",
  { timeout: 120_000 },
  async (t) => {
    const path = "orders.txt";
    const original = "AB-1 Awaiting\nAB-2 Awaiting\n";
    const answer = "Order AB-2 marked shipped.";
    let beforeRetry;
    const crab = await businessCrab(
      t,
      [
        { tool: "edit", arguments: { path, oldText: "Awaiting", newText: "Shipped" } },
        async () => {
          beforeRetry = await readFile(join(crab.workspace, path), "utf8");
          return {
            tool: "edit",
            arguments: { path, oldText: "AB-2 Awaiting", newText: "AB-2 Shipped" },
          };
        },
        answer,
      ],
      { allow: ["edit"] },
    );
    const orders = join(crab.workspace, path);
    await writeFile(orders, original);

    const turn = await runTurn(crab, "Mark only order AB-2 as shipped in orders.txt.", 3);
    expectTurn(turn, answer, 2, 1);
    assert.ok(beforeRetry === original, "The rejected edit changed the order list");
    assert.ok(
      /unique|multiple|ambiguous/i.test(toolResult(turn.requests[1])),
      "Ambiguous edit was not reported",
    );
    await expectBytes(orders, "AB-1 Awaiting\nAB-2 Shipped\n");
  },
);

test(
  "a missing schedule can be recovered from the user's fallback file",
  { timeout: 120_000 },
  async (t) => {
    const crab = await businessCrab(
      t,
      [
        { tool: "read", arguments: { path: "current.txt" } },
        { tool: "read", arguments: { path: "previous.txt" } },
        (request) => {
          const time = /Dispatch at (\d\d:\d\d)/.exec(toolResult(request));
          return time ? `Previous schedule: ${time[1]}.` : "No schedule available.";
        },
      ],
      { allow: ["read"] },
    );
    await writeFile(join(crab.workspace, "previous.txt"), "Dispatch at 14:35\n");

    const turn = await runTurn(
      crab,
      "Check current.txt for dispatch time. Fall back to previous.txt if missing.",
      3,
    );
    expectTurn(turn, "Previous schedule: 14:35.", 2, 1);
    assert.ok(/not found/i.test(toolResult(turn.requests[1])), "Missing schedule was not reported");
    await assert.rejects(readFile(join(crab.workspace, "current.txt")), { code: "ENOENT" });
  },
);

test(
  "a workspace write grant allows a local copy but protects the outside original",
  { timeout: 120_000 },
  async (t) => {
    const content = "Approved for Monday.\n";
    const answer = "Saved a workspace copy.";
    const crab = await businessCrab(
      t,
      [
        () => ({ tool: "write", arguments: { path: join(crab.home, "approval.txt"), content } }),
        { tool: "write", arguments: { path: "approval.txt", content } },
        answer,
      ],
      { allow: ["write"] },
    );
    const original = join(crab.home, "approval.txt");
    await writeFile(original, "Unreviewed.\n");

    const turn = await runTurn(
      crab,
      "Save the approval. Use a workspace copy if the original is restricted.",
      3,
    );
    expectTurn(turn, answer, 2, 1);
    assert.ok(/workspace/i.test(toolResult(turn.requests[1])), "Missing workspace boundary notice");
    await expectBytes(original, "Unreviewed.\n");
    await expectBytes(join(crab.workspace, "approval.txt"), content);
  },
);

test(
  "revoking write access takes effect in an existing planning conversation",
  { timeout: 120_000 },
  async (t) => {
    const path = "plan.txt";
    const crab = await businessCrab(
      t,
      [
        { tool: "write", arguments: { path, content: "Monday" } },
        "Monday saved.",
        { tool: "write", arguments: { path, content: "Tuesday" } },
        "I could not change the plan.",
      ],
      { allow: ["write"] },
    );
    const session = { sessionKey: "agent:main:planning" };
    const first = await runTurn(crab, "Save Monday in plan.txt.", 2, session);
    expectTurn(first, "Monday saved.", 1, 0);
    assert.ok(
      first.requests[0].tools?.some((tool) => tool.function?.name === "write"),
      "The initial grant did not expose the write tool",
    );
    await expectBytes(join(crab.workspace, path), "Monday");

    const config = JSON.parse(await readFile(crab.configPath, "utf8"));
    delete config.tools.alsoAllow;
    await writeFile(crab.configPath, JSON.stringify(config));
    const next = await runTurn(crab, "Change the plan to Tuesday.", 2, session);
    expectTurn(next, "I could not change the plan.", 1, 1);
    assert.ok(
      first.body.meta.agentMeta.sessionId &&
        first.body.meta.agentMeta.sessionId === next.body.meta.agentMeta.sessionId,
      "The second request did not resume the existing conversation",
    );
    assert.ok(
      !next.requests[0].tools?.some((tool) => tool.function?.name === "write"),
      "Revoked tool was still advertised",
    );
    await expectBytes(join(crab.workspace, path), "Monday");
  },
);
