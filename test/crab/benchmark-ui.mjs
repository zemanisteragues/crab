import assert from "node:assert/strict";
import { openBrowser, sendMessage } from "./browser.mjs";

export async function measureChatUi(crab, { runs, warmup, signal, replies }) {
  signal?.throwIfAborted();
  const { browser, page } = await openBrowser(crab);
  const abort = () => void browser.close().catch(() => {});
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const samples = [];
    const { requests } = crab.model;
    const chat = page.locator(".chat-pane-cache__pane--active .chat-group.assistant .chat-text");
    for (let round = 0; round < warmup + runs; round++) {
      signal?.throwIfAborted();
      const id = replies.length + 1;
      const prompt = `Check shipment ${id}.`;
      const reply = `Shipment ${id} is ready.`;
      const response = chat.getByText(reply, { exact: true });
      replies.push(reply);
      const start = performance.now();
      await sendMessage(page, prompt);
      try {
        await response.waitFor();
      } catch {
        assert.fail("Expected one visible reply for the current benchmark turn");
      }
      const elapsed = performance.now() - start;
      assert.equal(requests.length, id, "Expected one model request per UI turn");
      const matches = requests
        .at(-1)
        .messages.filter(
          ({ role, content }) => role === "user" && JSON.stringify(content).includes(prompt),
        );
      assert.equal(matches.length, 1, "Expected the current prompt exactly once");
      if (round >= warmup) {
        samples.push(elapsed);
      }
    }
    return samples;
  } finally {
    signal?.removeEventListener("abort", abort);
    await browser.close();
  }
}
