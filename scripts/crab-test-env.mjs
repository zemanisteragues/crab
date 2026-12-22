import { once } from "node:events";
import { parseArgs } from "node:util";
import { openBrowser, sendMessage } from "../test/crab/browser.mjs";
import { createCrab } from "../test/crab/environment.mjs";
import { interactiveReply } from "../test/crab/model.mjs";

const { values } = parseArgs({
  options: {
    check: { type: "boolean", default: false },
    help: { type: "boolean", short: "h" },
  },
});

async function runSession(check) {
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(name, stop);
  }
  let crab;
  let browser;
  try {
    console.log("Starting Crab with a temporary profile and a local test model...");
    crab = await createCrab({ signal });
    await crab.start();
    const session = await openBrowser(crab, { headless: check });
    browser = session.browser;
    const { page } = session;
    signal.throwIfAborted();
    if (check) {
      await sendMessage(page, "Test the connection.");
      await page
        .locator(".chat-group.assistant")
        .getByText(interactiveReply, { exact: true })
        .waitFor();
      console.log("Crab displayed the local model reply.");
      return;
    }

    console.log(`Crab is ready at ${crab.url} in a separate browser window.`);
    console.log("The model returns a fixed reply. Use test data only.");
    console.log("Close the test tab or press Ctrl+C to remove this profile.");
    page.once("close", stop);
    browser.once("disconnected", stop);
    if (!page.isClosed() && browser.isConnected()) {
      await once(signal, "abort");
    }
  } catch (error) {
    if (!signal.aborted) {
      throw error;
    }
  } finally {
    try {
      await browser?.close();
    } finally {
      await crab?.close();
    }
  }
}

if (values.help) {
  console.log(
    "pnpm crab:test-env opens a temporary Crab chat. Add --check for a headless round trip.",
  );
} else {
  await runSession(values.check);
}
