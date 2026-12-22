import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createCrab } from "./environment.mjs";

export async function businessCrab(t, replies, { allow = [] } = {}) {
  const crab = await createCrab({ replies, signal: t.signal });
  t.after(() => crab.close());
  if (allow.length) {
    const config = JSON.parse(await readFile(crab.configPath, "utf8"));
    config.tools.alsoAllow = allow;
    await writeFile(crab.configPath, JSON.stringify(config));
  }
  return crab;
}

export async function runTurn(crab, prompt, expectedCalls, { sessionId, sessionKey } = {}) {
  const start = crab.model.requests.length;
  const result = await crab.cli(
    "agent",
    "--local",
    "--agent",
    "main",
    ...(sessionId ? ["--session-id", sessionId] : []),
    ...(sessionKey ? ["--session-key", sessionKey] : []),
    "--message",
    prompt,
    "--timeout",
    "30",
    "--json",
  );
  const requests = crab.model.requests.slice(start);
  assert.equal(requests.length, expectedCalls, "Unexpected number of model requests this turn");
  if (requests.length) {
    const { messages } = requests[0];
    const current = messages.slice(1 + messages.findLastIndex(({ role }) => role === "assistant"));
    const expected = JSON.stringify(prompt).slice(1, -1);
    assert.ok(
      current.some(
        ({ role, content }) => role === "user" && JSON.stringify(content)?.includes(expected),
      ),
      "User message did not reach the model",
    );
  }
  try {
    return { code: result.code, body: JSON.parse(result.stdout), stderr: result.stderr, requests };
  } catch {
    throw new Error("The agent did not return JSON");
  }
}
