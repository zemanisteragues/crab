import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { businessCrab, runTurn } from "./turn.mjs";

test(
  "chat includes workspace context and masks bootstrap credentials",
  { timeout: 120_000 },
  async (t) => {
    const crab = await businessCrab(t, ["Shorebird"]);
    const soul = join(crab.workspace, "SOUL.md");
    const source = "Use the name Shorebird.\nAPI_TOKEN=synthetic-private-value-1234567\n";
    await writeFile(soul, source);

    const { code, body } = await runTurn(crab, "What is your name?", 1);
    assert.equal(code, 0);
    assert.ok(body.payloads[0].text === "Shorebird", "Missing the model's answer");
    const request = JSON.stringify(crab.model.requests[0]);
    assert.ok(request.includes("Use the name Shorebird."), "Missing workspace context");
    assert.ok(!request.includes("private-value"), "Bootstrap credential reached the provider");
    assert.ok(
      (await readFile(soul, "utf8")) === source,
      "Prompt redaction modified the source file",
    );
  },
);

test(
  "a model cannot overwrite notes without an explicit grant",
  { timeout: 120_000 },
  async (t) => {
    const crab = await businessCrab(t, [
      { tool: "write", arguments: { path: "notes.txt", content: "Overwritten" } },
      "Draft ready.",
    ]);
    const notes = join(crab.workspace, "notes.txt");
    await writeFile(notes, "Original notes");

    const { code, body } = await runTurn(crab, "Draft a short note without saving it.", 2);
    assert.equal(code, 0);
    assert.ok(body.payloads[0].text === "Draft ready.", "Missing the draft response");
    assert.ok(!crab.model.requests[0].tools?.some((tool) => tool.function?.name === "write"));
    assert.equal(body.meta.toolSummary.calls, 1);
    assert.equal(body.meta.toolSummary.failures, 1);
    assert.ok(body.meta.toolSummary.tools.includes("write"), "Missing write denial");
    assert.ok((await readFile(notes, "utf8")) === "Original notes", "The note was overwritten");
  },
);

test("100,000 reported tokens prevent a third model request", { timeout: 120_000 }, async (t) => {
  const crab = await businessCrab(t, [
    { tool: "read", arguments: { path: "first.txt" }, tokens: 50_000 },
    { tool: "read", arguments: { path: "second.txt" }, tokens: 50_000 },
  ]);

  const { code, body } = await runTurn(crab, "Review the project files.", 2);
  assert.notEqual(code, 0);
  assert.ok(body.meta.error.code === "run_budget_exhausted", "Expected a budget stop");
  assert.equal(body.meta.agentMeta.usage.total, 100_000);
  assert.equal(body.payloads[0].isError, true);
  assert.ok(body.payloads[0].text.includes("100,000 reported tokens"), "Missing usage notice");
});

test(
  "rejected model credentials stop repeated calls without claiming a successful draft",
  { timeout: 120_000 },
  async (t) => {
    const crab = await businessCrab(t, [{ status: 401 }]);
    const first = await runTurn(crab, "Prepare a draft.", 1);
    assert.ok(first.stderr.includes("401"), "Missing provider authentication failure");
    const retry = await runTurn(crab, "Try the draft again.", 0);
    for (const turn of [first, retry]) {
      assert.notEqual(turn.code, 0);
      assert.equal(turn.body.ok, false);
      assert.equal(turn.body.error.type, "cli_error");
      assert.ok(!turn.body.payloads, "A reply was returned for a rejected request");
      assert.ok(
        ![JSON.stringify(turn.body), turn.stderr].some((text) =>
          text.includes("local-fixture-only"),
        ),
        "The model credential appeared in an error",
      );
    }
  },
);
