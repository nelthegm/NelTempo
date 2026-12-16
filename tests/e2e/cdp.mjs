/**
 * Minimal Chrome DevTools Protocol client (no dependencies: Node 22+ WebSocket).
 * One browser connection; isolated browser contexts give each client its own
 * cookies, so a GM and a player can be logged in side by side.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const BROWSER_CANDIDATES = [
  process.env.E2E_BROWSER,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);

export function findBrowser() {
  const found = BROWSER_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("No Chrome/Edge found. Set E2E_BROWSER to a Chromium executable.");
  return found;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function launchBrowser({ profileDir, port = 9333, headless = true }) {
  mkdirSync(profileDir, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--window-size=1600,900",
    headless ? "--headless=new" : null,
    "about:blank",
  ].filter(Boolean);
  const process_ = spawn(findBrowser(), args, { stdio: "ignore" });
  let version = null;
  for (let attempt = 0; attempt < 100 && !version; attempt += 1) {
    await sleep(150);
    version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).catch(() => null);
  }
  if (!version) throw new Error("Browser did not expose the DevTools endpoint.");
  const browser = new Browser(version.webSocketDebuggerUrl, process_);
  await browser.open();
  return browser;
}

class Browser {
  constructor(url, child) {
    this.url = url;
    this.child = child;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = resolve;
      this.ws.onerror = (event) => reject(new Error(`CDP socket error: ${event.message ?? "unknown"}`));
      this.ws.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.id && this.pending.has(message.id)) {
          const { resolve: done, reject: fail, method } = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) fail(new Error(`${method}: ${message.error.message}`));
          else done(message.result);
          return;
        }
        for (const listener of this.listeners) listener(message);
      };
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  /** A page in its own browser context (separate cookies/storage). */
  async newIsolatedPage(name) {
    const { browserContextId } = await this.send("Target.createBrowserContext", { disposeOnDetach: true });
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this, sessionId, name);
    await page.init();
    return page;
  }

  async close() {
    try {
      await this.send("Browser.close");
    } catch (_error) {
      // already gone
    }
    try {
      this.ws?.close();
    } catch (_error) {
      // ignore
    }
    try {
      this.child?.kill();
    } catch (_error) {
      // ignore
    }
  }
}

export class Page {
  constructor(browser, sessionId, name) {
    this.browser = browser;
    this.sessionId = sessionId;
    this.name = name;
    this.console = [];
    browser.listeners.add((message) => {
      if (message.sessionId !== sessionId) return;
      if (message.method === "Runtime.consoleAPICalled") {
        const text = message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ");
        const url = message.params.stackTrace?.callFrames?.[0]?.url ?? "";
        this.console.push({ type: message.params.type, text, url });
      } else if (message.method === "Runtime.exceptionThrown") {
        const details = message.params.exceptionDetails;
        this.console.push({
          type: "exception",
          text: details.exception?.description ?? details.text,
          url: details.url ?? details.stackTrace?.callFrames?.[0]?.url ?? "",
        });
      }
    });
  }

  send(method, params = {}) {
    return this.browser.send(method, params, this.sessionId);
  }

  async init() {
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.setViewport(1600, 900);
  }

  setViewport(width, height) {
    return this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  }

  async goto(url) {
    await this.send("Page.navigate", { url });
    await this.waitFor("document.readyState === 'complete'", { timeout: 30000, label: `load ${url}` });
  }

  /** Evaluate an async expression in the page and return its JSON value. */
  async eval(expression, { label = "eval" } = {}) {
    const result = await this.send("Runtime.evaluate", {
      expression: `(async () => { ${expression.includes("return") ? expression : `return (${expression});`} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`[${this.name}] ${label}: ${description}`);
    }
    return result.result.value;
  }

  async waitFor(expression, { timeout = 20000, interval = 200, label = expression } = {}) {
    const deadline = Date.now() + timeout;
    let last = null;
    while (Date.now() < deadline) {
      try {
        last = await this.eval(`return Boolean(${expression});`, { label });
        if (last) return true;
      } catch (_error) {
        // page may be navigating
      }
      await sleep(interval);
    }
    throw new Error(`[${this.name}] timed out waiting for: ${label}`);
  }

  async screenshot(path) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path, Buffer.from(data, "base64"));
    return path;
  }
}

export { sleep };
export const artifactsDir = (root) => {
  const dir = join(root, "tests", "e2e", "artifacts");
  mkdirSync(dir, { recursive: true });
  return dir;
};
