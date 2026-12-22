import assert from "node:assert/strict";
import { test } from "node:test";
import { openBrowser, sendMessage, waitForChat } from "./browser.mjs";
import { createCrab } from "./environment.mjs";

async function checkTranscript(page, prompt, reply) {
  const chat = page.locator(".chat-pane-cache__pane--active");
  for (const [role, text] of [
    ["user", prompt],
    ["assistant", reply],
  ]) {
    const messages = chat.locator(`.chat-group.${role} .chat-text`);
    try {
      await messages.getByText(text, { exact: true }).waitFor();
    } catch {
      assert.fail(`Expected one visible ${role} message with the correct text`);
    }
  }
}

test("chat sends once and restores both messages after reload", { timeout: 120_000 }, async (t) => {
  const prompt = "Suggest a name for the coastal project.";
  const reply = "Call it Tidal Basin.";
  const crab = await createCrab({ replies: [reply], signal: t.signal });
  let browser = null;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await crab.close();
    }
  });
  await crab.start();
  const session = await openBrowser(crab);
  browser = session.browser;
  const { page } = session;
  await sendMessage(page, prompt);
  await checkTranscript(page, prompt, reply);
  await page.reload();
  await waitForChat(page);
  await checkTranscript(page, prompt, reply);
  const { requests } = crab.model;
  assert.equal(requests.length, 1, "Unexpected number of model requests");
  assert.ok(
    requests[0].messages.some(
      (message) => message.role === "user" && JSON.stringify(message.content).includes(prompt),
    ),
    "User message did not reach the model",
  );
});
