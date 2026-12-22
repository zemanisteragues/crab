import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { resolvePlaywrightChromiumExecutablePath } from "../../ui/src/test-helpers/playwright-chromium.ts";

export async function waitForChat(page) {
  await page.waitForFunction(
    () => window.openclawControlUi?.snapshot().gatewayPhase === "connected",
  );
  await page.getByRole("textbox", { name: "Chat composer", exact: true }).waitFor();
}

export async function sendMessage(page, prompt) {
  try {
    await page.getByRole("textbox", { name: "Chat composer", exact: true }).fill(prompt);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
  } catch {
    throw new Error("Could not send a message from the chat composer");
  }
}

export async function launchBrowser({ home }, { headless = true } = {}) {
  const executablePath =
    process.env.CHROME_BIN ||
    [
      resolvePlaywrightChromiumExecutablePath(chromium.executablePath(), process.env, existsSync),
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ].find(existsSync);
  const env = { HOME: home, USERPROFILE: home, TMPDIR: home };
  for (const key of [
    "PATH",
    "SystemRoot",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
  ]) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }
  const options = {
    headless,
    chromiumSandbox: true,
    env,
    executablePath,
    channel: !executablePath && process.platform === "win32" ? "chrome" : undefined,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    args: [
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
    ],
  };
  try {
    return await chromium.launch(options);
  } catch {
    throw new Error(
      "Could not launch sandboxed Chromium. Set CHROME_BIN to a Chrome or Chromium executable",
    );
  }
}

export async function openBrowser(crab, options) {
  const browser = await launchBrowser(crab, options);
  let stage = "open the Crab login page";
  try {
    const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block" });
    const chat = new URL("/chat", crab.url);
    const deadline = Date.now() + 30_000;
    let response = await page.goto(chat.href);
    while (
      response?.status() === 503 &&
      response.headers()["retry-after"] === "1" &&
      Date.now() < deadline
    ) {
      await delay(1000);
      response = await page.goto(chat.href);
    }
    if (!response?.ok()) {
      stage += ` (HTTP ${response?.status() ?? "no response"})`;
      throw new Error("Login page unavailable");
    }
    const secret = page.getByLabel("Gateway secret", { exact: true });
    await secret.waitFor();
    if (new URL(page.url()).origin !== chat.origin) {
      throw new Error("Unexpected login origin");
    }
    stage = "sign in to the Crab gateway";
    await secret.fill(crab.token);
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    stage = "connect to Crab chat";
    await waitForChat(page);
    return { browser, page };
  } catch {
    await browser.close();
    throw new Error(`Could not ${stage}`);
  }
}
