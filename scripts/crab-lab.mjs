import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createLab } from "./crab-lab/lab.mjs";
import { startServer } from "./crab-lab/server.mjs";

const { values } = parseArgs({
  options: { "no-open": { type: "boolean" }, help: { type: "boolean", short: "h" } },
});

async function exportDownload(download, origin) {
  const name = download.suggestedFilename();
  if (!download.url().startsWith(`blob:${origin}/`) || !/^crab-[a-z-]+-\d+\.json$/u.test(name)) {
    return;
  }
  const directory = join(import.meta.dirname, "../.artifacts/crab/lab/exports");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const filename = `${randomUUID()}-${name}`;
  await download.saveAs(join(directory, filename));
  console.log(`Report saved to .artifacts/crab/lab/exports/${filename}`);
}

async function launch() {
  const lab = await createLab();
  const server = await startServer(lab);
  const controller = new AbortController();
  const stop = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) {
    process.once(signal, stop);
  }
  let browser;
  let home;
  const downloads = new Set();
  try {
    if (values["no-open"]) {
      console.log("Open this private link locally. Keep it out of shared logs.");
      console.log(server.url);
    } else {
      const { launchBrowser } = await import("../test/crab/browser.mjs");
      home = await mkdtemp(join(tmpdir(), "crab-lab-window-"));
      try {
        browser = await launchBrowser({ home }, { headless: false });
        browser.once("disconnected", stop);
        const page = await browser.newPage({ viewport: null, serviceWorkers: "block" });
        page.on("download", (download) => {
          const task = exportDownload(download, new URL(server.url).origin)
            .catch(() => console.error("Could not save the report."))
            .finally(() => downloads.delete(task));
          downloads.add(task);
        });
        page.once("close", stop);
        await page.goto(server.url);
      } catch {
        throw new Error(
          "Could not open Chromium. Use pnpm crab:lab --no-open for a private browser link.",
        );
      }
      console.log("Crab Test Lab is open. Closing its tab stops this session.");
    }
    console.log("Press Ctrl+C to stop the dashboard and any active run.");
    if (!controller.signal.aborted) {
      await once(controller.signal, "abort");
    }
  } finally {
    for (const signal of signals) {
      process.off(signal, stop);
    }
    await Promise.allSettled(downloads);
    await Promise.allSettled([server.close(), lab.close(), browser?.close()]);
    if (home) {
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

if (values.help) {
  console.log("pnpm crab:lab opens Crab Test Lab. Add --no-open to use your own browser.");
} else {
  await launch();
}
