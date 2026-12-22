import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { businessCrab, runTurn } from "../turn.mjs";

async function exchange(crab, session, prompt, answer) {
  const { code, body, requests } = await runTurn(crab, prompt, 1, session);
  assert.equal(code, 0);
  assert.equal(body.payloads.length, 1, "Expected only the current answer");
  assert.ok(body.payloads[0].text === answer, "Unexpected answer");
  const sessionId = body.meta.agentMeta.sessionId;
  assert.ok(sessionId, "Missing resumable session ID");
  return { sessionId, request: requests[0], body };
}

function assertHistory({ request }, ...lines) {
  const dialogue = request.messages
    .map(({ role, content }) => ({ role, text: JSON.stringify(content) }))
    .filter(({ text }) => lines.some((line) => text.includes(line)));
  assert.equal(dialogue.length, lines.length, "Missing or duplicated turn in model history");
  for (const [index, message] of dialogue.entries()) {
    assert.equal(message.role, index % 2 === 0 ? "user" : "assistant");
    assert.ok(message.text.includes(lines[index]), "Turn out of order");
  }
}

function assertPrivate(turn, ...excluded) {
  const request = JSON.stringify(turn.request);
  const output = JSON.stringify(turn.body);
  for (const text of excluded) {
    assert.ok(!request.includes(text), "Another conversation reached the model");
    assert.ok(!output.includes(text), "Another conversation reached CLI output");
  }
}

function latestUserMatch(pattern) {
  return ({ messages }) => {
    const userTurns = messages.filter((message) => message.role === "user");
    return JSON.stringify(userTurns).match(pattern)?.at(-1) ?? "No match found.";
  };
}

test(
  "resuming by ID keeps a correction after the original request",
  { timeout: 180_000 },
  async (t) => {
    const original = "Arrange pickup at Bay 19.";
    const correction = "Correction, change the pickup to Bay 42.";
    const question = "Which pickup location is current?";
    const crab = await businessCrab(t, [
      "Pickup noted.",
      "Location updated.",
      latestUserMatch(/Bay \d+/g),
    ]);
    const session = { sessionKey: "dispatch" };
    const first = await exchange(crab, session, original, "Pickup noted.");
    const changed = await exchange(crab, session, correction, "Location updated.");
    assert.equal(changed.sessionId, first.sessionId);
    assertHistory(changed, original, "Pickup noted.", correction);
    const resumed = await exchange(crab, { sessionId: first.sessionId }, question, "Bay 42");
    assert.equal(resumed.sessionId, first.sessionId);
    assertHistory(resumed, original, "Pickup noted.", correction, "Location updated.", question);
  },
);

test(
  "interleaved client conversations keep both sides of each exchange private",
  { timeout: 180_000 },
  async (t) => {
    const north = "Review the Snowcap proposal.";
    const south = "Review the Mangrove proposal.";
    const question = "Which proposal did we discuss?";
    const crab = await businessCrab(t, [
      "Draft N-717.",
      "Draft S-929.",
      latestUserMatch(/Snowcap|Mangrove/g),
    ]);
    const first = await exchange(crab, { sessionKey: "north" }, north, "Draft N-717.");
    const other = await exchange(crab, { sessionKey: "south" }, south, "Draft S-929.");
    assert.notEqual(other.sessionId, first.sessionId);
    assertPrivate(other, "Snowcap", "N-717");
    const resumed = await exchange(crab, { sessionKey: "agent:main:north" }, question, "Snowcap");
    assert.equal(resumed.sessionId, first.sessionId);
    assertHistory(resumed, north, "Draft N-717.", question);
    assertPrivate(resumed, "Mangrove", "S-929");
  },
);

test(
  "repeating the same prompt creates a distinct turn in a mixed-case session",
  { timeout: 120_000 },
  async (t) => {
    const session = { sessionId: "Ticket-A12" };
    const prompt = "Give me another headline.";
    const crab = await businessCrab(t, ["Morning tide", "Evening sky"]);
    const first = await exchange(crab, session, prompt, "Morning tide");
    const second = await exchange(crab, session, prompt, "Evening sky");
    assert.equal(first.sessionId, session.sessionId);
    assert.equal(second.sessionId, session.sessionId);
    assertHistory(second, prompt, "Morning tide", prompt);
  },
);

test(
  "two local profiles can reuse a session ID without sharing workspace context or history",
  { timeout: 180_000 },
  async (t) => {
    const session = { sessionId: "weekly-review" };
    const prompt = "Prepare my weekly review.";
    const first = await businessCrab(t, ["Dune report"]);
    const second = await businessCrab(t, ["Lake report"]);
    await writeFile(join(first.workspace, "SOUL.md"), "Project name is Cedarbrook.");
    await writeFile(join(second.workspace, "SOUL.md"), "Project name is Maplehaven.");
    const a = await exchange(first, session, prompt, "Dune report");
    const b = await exchange(second, session, prompt, "Lake report");
    assert.equal(a.sessionId, session.sessionId);
    assert.equal(b.sessionId, session.sessionId);
    assert.ok(JSON.stringify(a.request.messages).includes("Cedarbrook"), "Missing first workspace");
    assert.ok(
      JSON.stringify(b.request.messages).includes("Maplehaven"),
      "Missing second workspace",
    );
    assertPrivate(a, "Maplehaven", "Lake report");
    assertPrivate(b, "Cedarbrook", "Dune report");
    assertHistory(b, prompt);
  },
);
