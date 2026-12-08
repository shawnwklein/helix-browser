// Real-browser walk of Helix's AI connections, run inside Electron.
//   xvfb-run -a electron --no-sandbox scripts/ui-pass.mjs
// Starts the dev server with a throwaway home and settings folder, fake
// Claude/Codex apps on PATH and a local mock AI server, then uses the app the
// way a person would: find the Connect AI button, turn on a subscription,
// see a signed-out one explain itself, save an API key, add a server, put a
// broke server first and check Helix falls through. Fails on console
// errors/warnings, failed requests, error banners or anything missing.
import { app, BrowserWindow, session } from "electron";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

app.disableHardwareAcceleration();
app.commandLine.appendSwitch("no-sandbox");
app.commandLine.appendSwitch("disable-gpu");

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const shots = path.join(root, "scripts", "shots");
fs.mkdirSync(shots, { recursive: true });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "helix-ui-"));
const configDir = path.join(scratch, "config");
const fakeHome = path.join(scratch, "home");
const fakeBin = path.join(scratch, "bin");
for (const d of [configDir, fakeHome, fakeBin]) fs.mkdirSync(d, { recursive: true });

// ------------------------------------------------------------ fake subscription apps
const nodeBin = execFileSync("sh", ["-c", "command -v node"]).toString().trim();
fs.symlinkSync(nodeBin, path.join(fakeBin, "node"));
const fake = (name, body) => {
  const f = path.join(fakeBin, name);
  fs.writeFileSync(f, `#!/usr/bin/env node\n${body}\n`);
  fs.chmodSync(f, 0o755);
};
const META = {
  title: "Fusion is still a lab result",
  verdict: "Net electricity to a grid has not happened yet.",
  holds: ["Ignition-class shots have been repeated."],
  fails: ["Grid power this decade is not established."],
  tensions: ["Private timelines versus public physics."],
  followups: ["Which plant would be first?"],
  nextTabs: [],
};
fake(
  "claude",
  `let input="";process.stdin.on("data",d=>input+=d);process.stdin.on("end",()=>{
  const a=process.argv.slice(2);const sys=require("fs").readFileSync(a[a.indexOf("--system-prompt-file")+1],"utf8");
  const out=(o)=>console.log(JSON.stringify(o));
  const text=/connection check/.test(sys)?"ready":"«helix»"+${JSON.stringify(JSON.stringify(META))}+"«/helix»\\nClaude answer body [[1]](https://www.iter.org/news).";
  out({type:"system",subtype:"init"});
  out({type:"stream_event",event:{type:"message_start",message:{id:"m"}}});
  out({type:"stream_event",event:{type:"content_block_delta",delta:{type:"text_delta",text}}});
  out({type:"stream_event",event:{type:"message_delta",delta:{stop_reason:"end_turn"}}});
  out({type:"result",subtype:"success",result:text});
});`,
);
fake(
  "codex",
  `process.stdin.resume();process.stdin.on("end",()=>{console.log(JSON.stringify({type:"turn.failed",error:{message:"workspace routing discovery unauthorized (401)"}}));process.exit(1);});`,
);

for (const k of ["XAI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENROUTER_API_KEY", "HELIX_MODEL"]) {
  delete process.env[k];
}
process.env.HELIX_CONFIG_DIR = configDir;
process.env.HOME = fakeHome;
process.env.PATH = `${fakeBin}:/usr/bin:/bin`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ mock AI + web
let mockBase = "";
const asked = [];
const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const url = req.url || "";
    if (url.startsWith("/broke/")) {
      res.writeHead(402, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Insufficient credits. Add more at the billing page." } }));
      return;
    }
    if (url === "/ok/v1/models") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "mock-llm" }, { id: "mock-small" }] }));
      return;
    }
    if (url === "/ok/v1/chat/completions") {
      const j = JSON.parse(body || "{}");
      const sys = j.messages?.[0]?.content || "";
      const user = j.messages?.[1]?.content || "";
      asked.push({ sys, user });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (t) => res.write(`data: ${JSON.stringify({ id: "c1", choices: [{ delta: { content: t } }] })}\n\n`);
      if (/connection check/.test(sys)) send("ready");
      else {
        send(`«helix»${JSON.stringify(META)}«/helix»\n`);
        send(`Mock answer body, grounded in [[1]](${mockBase}/page/1).`);
      }
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    if (url === "/search") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<div class="result"><a class="result__a" href="${mockBase}/page/1">Fusion lab report</a><a class="result__snippet">Fusion lab shots repeated.</a></div>`);
      return;
    }
    if (url.startsWith("/page/")) {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><head><title>Fusion lab report</title></head><body><article><h1>Fusion lab report</h1><p>Ignition-class fusion shots were repeated this year. No fusion plant has delivered net electricity to a grid.</p></article></body></html>");
      return;
    }
    res.writeHead(404);
    res.end();
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
mockBase = `http://127.0.0.1:${mock.address().port}`;
process.env.HELIX_SEARCH_ENDPOINT = `${mockBase}/search`;

// ------------------------------------------------------------ dev server
const { createServer } = await import(path.join(root, "node_modules/vite/dist/node/index.js"));
const vite = await createServer({
  root,
  configFile: path.join(root, "vite.config.ts"),
  logLevel: "error",
  server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false },
});
await vite.listen();
const appUrl = vite.resolvedUrls.local[0];

// ------------------------------------------------------------ helpers
const problems = [];
const log = [];
let win;

const evalJs = (code) => win.webContents.executeJavaScript(code, true);
const text = () => evalJs("document.body.textContent");
async function waitFor(what, test, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return;
    await sleep(120);
  }
  const t = await text().catch(() => "");
  throw new Error(`timed out waiting for ${what}. Screen:\n${t.slice(0, 1500)}`);
}
async function shot(name) {
  win.webContents.invalidate();
  await evalJs("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await sleep(150);
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(shots, `${name}.png`), img.toPNG());
  log.push(name);
}
/** Click the first visible, enabled element matching selector whose text includes needle. */
async function click(selector, needle = "") {
  const ok = await evalJs(`(() => {
    const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const el = els.find((e) => (e.textContent || e.value || "").includes(${JSON.stringify(needle)}) && e.getClientRects().length);
    if (!el || el.disabled) return el ? "disabled" : false;
    el.scrollIntoView({ block: "center" });
    el.click();
    return true;
  })()`);
  if (ok !== true) throw new Error(`could not click ${selector} "${needle}" (${ok || "not found"})`);
  await sleep(80);
}
async function type(selector, value) {
  const ok = await evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.focus();
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  if (!ok) throw new Error(`no input ${selector}`);
  await sleep(60);
}
async function key(code) {
  win.webContents.sendInputEvent({ type: "keyDown", keyCode: code });
  win.webContents.sendInputEvent({ type: "char", keyCode: code });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode: code });
  await sleep(120);
}
const count = (sel) => evalJs(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const rowText = (kind) => evalJs(`document.querySelector('.conn-row[data-kind="${kind}"]')?.textContent || ""`);
const order = () => evalJs(`[...document.querySelectorAll(".conn-order li")].map((li) => li.querySelector(".conn-order-name")?.textContent)`);
async function noBanner(where) {
  const errs = await evalJs(`[...document.querySelectorAll(".err")].map((e) => e.textContent)`);
  if (errs.length) problems.push(`${where}: error banner shown: ${errs.join(" | ")}`);
}
async function layoutCheck(where) {
  const out = await evalJs(`(() => {
    const out = [];
    const sheet = document.querySelector(".modal.connections");
    if (sheet && sheet.scrollWidth > sheet.clientWidth + 1) out.push("sheet scrolls sideways");
    for (const row of document.querySelectorAll(".conn-row")) {
      const box = row.getBoundingClientRect();
      for (const el of row.querySelectorAll("b, span, button, input")) {
        if (!el.getClientRects().length) continue;
        const r = el.getBoundingClientRect();
        if (r.right > box.right + 1 || r.left < box.left - 1) out.push("spills out of " + (row.dataset.kind || "row") + ": " + (el.textContent || el.getAttribute("aria-label") || el.tagName).slice(0, 40));
      }
    }
    return out;
  })()`);
  for (const s of out) problems.push(`${where} layout: ${s}`);
}
async function buttonVisible() {
  return evalJs(`(() => { const b = document.querySelector(".ai-button"); if (!b) return false; const r = b.getBoundingClientRect(); return r.width > 20 && r.right <= innerWidth + 1 && getComputedStyle(b).display !== "none"; })()`);
}

// ------------------------------------------------------------ walk
app.whenReady().then(async () => {
  const exitCode = await (async () => {
    try {
      win = new BrowserWindow({
        width: 1440,
        height: 920,
        show: false,
        backgroundColor: "#0B0A09",
        paintWhenInitiallyHidden: true,
        webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
      });
      win.webContents.on("console-message", (_e, level, message, line, source) => {
        if (level < 2) return;
        if (/Electron Security Warning|Download the React DevTools/.test(message)) return;
        problems.push(`console ${level === 2 ? "warning" : "error"}: ${message} (${source}:${line})`);
      });
      win.webContents.on("render-process-gone", (_e, d) => problems.push(`renderer gone: ${d.reason}`));
      session.defaultSession.webRequest.onCompleted((d) => {
        if (d.url.startsWith(appUrl) && d.statusCode >= 400) problems.push(`HTTP ${d.statusCode} ${d.method} ${d.url}`);
      });
      session.defaultSession.webRequest.onErrorOccurred((d) => {
        if (d.url.startsWith(appUrl) && d.error !== "net::ERR_ABORTED") problems.push(`request failed ${d.error} ${d.url}`);
      });
      await session.defaultSession.clearStorageData();

      // 1. Fresh start: a clear way in, at full width and in a narrow window.
      await win.loadURL(appUrl);
      await waitFor("home", async () => (await text()).toLowerCase().includes("read the web"));
      await waitFor("Connect AI button", async () => (await evalJs(`document.querySelector(".ai-button.demo")?.textContent`)) === "Connect AI");
      if (!(await buttonVisible())) problems.push("Connect AI button not visible at full width");
      if (!(await text()).includes("No AI connected yet")) problems.push("home does not say no AI is connected");
      win.setSize(820, 760);
      await sleep(300);
      if (!(await buttonVisible())) problems.push("Connect AI button hidden in a narrow window");
      win.setSize(1440, 920);
      await sleep(300);
      await shot("ai-01-home-not-connected");

      // 2. The home callout opens the sheet.
      await click(".connect-callout .btn", "Connect your AI");
      await waitFor("sheet", async () => (await text()).includes("Answers come from"));
      if (!(await text()).includes("nothing yet")) problems.push("sheet does not say nothing is connected");
      const claudeRow = await rowText("claude-cli");
      if (!claudeRow.includes("Found on this computer") || !claudeRow.includes("Turn on")) problems.push(`Claude row: ${claudeRow}`);
      const geminiRow = await rowText("gemini-cli");
      if (!geminiRow.includes("Not installed")) problems.push(`Gemini row should say not installed: ${geminiRow}`);
      if (await count('.conn-row[data-kind="gemini-cli"] button.go')) problems.push("a missing app still offers Turn on");
      for (const kind of ["xai", "openai", "anthropic", "gemini", "openrouter"]) {
        if (!(await count(`.conn-row[data-kind="${kind}"] input[type=password]`))) problems.push(`${kind} has no key box`);
      }
      await layoutCheck("empty sheet");
      await shot("ai-02-sheet-empty");

      // 3. Turn on a subscription: it saves and checks itself.
      await click('.conn-row[data-kind="claude-cli"] button.go', "Turn on");
      await waitFor("Claude working", async () => (await rowText("claude-cli")).includes("Working"), 20000);
      if (JSON.stringify(await order()) !== JSON.stringify(["Claude"])) problems.push(`order after Claude: ${await order()}`);
      await waitFor("button names Claude", async () => (await evalJs(`document.querySelector(".ai-button.live")?.textContent`)) === "Claude");

      // 4. A signed-out subscription explains how to sign in.
      await click('.conn-row[data-kind="codex-cli"] button.go', "Turn on");
      await waitFor("Codex check", async () => (await count('.conn-row[data-kind="codex-cli"] .conn-check.bad')) === 1, 20000);
      const codexRow = await rowText("codex-cli");
      if (!codexRow.includes("codex login")) problems.push(`signed-out ChatGPT does not say how to sign in: ${codexRow}`);
      await click('.conn-row[data-kind="codex-cli"] button', "Turn off");
      await waitFor("Codex off", async () => !(await rowText("codex-cli")).includes("Turn off"));

      // 5. Paste an API key: Save key turns it on and hides the key.
      await type('.conn-row[data-kind="openai"] input[type=password]', "sk-test-not-real-7777");
      await click('.conn-row[data-kind="openai"] button.go', "Save key");
      await waitFor("key saved", async () => (await rowText("openai")).includes("Key …7777"));
      const openaiRow = await rowText("openai");
      if (!openaiRow.includes("On")) problems.push(`OpenAI not on after Save key: ${openaiRow}`);
      if ((await text()).includes("sk-test-not-real")) problems.push("API key visible on the page");
      await click('.conn-row[data-kind="openai"] button.conn-link', "Remove key");
      await waitFor("key removed", async () => (await count('.conn-row[data-kind="openai"] input[type=password]')) === 1);

      // 6. Add a server.
      await click(".conn-row.add button", "Add");
      await type('.conn-server input[aria-label="Server address"]', `${mockBase}/ok/v1`);
      await waitFor("server model list", async () =>
        (await evalJs(`document.querySelector('.conn-server input[aria-label="Server model"]')?.value`)) === "mock-llm",
      );
      await type('.conn-server input[aria-label="Server name"]', "Mock AI");
      await click(".conn-server button.go", "Save and turn on");
      await waitFor("server working", async () =>
        evalJs(`[...document.querySelectorAll('.conn-row[data-kind="compatible"]')].some((r) => r.textContent.includes("Mock AI") && r.textContent.includes("Working"))`),
        20000,
      );
      if (JSON.stringify(await order()) !== JSON.stringify(["Claude", "Mock AI"])) problems.push(`order after server: ${await order()}`);

      // 7. A broke server goes first; Helix must fall through to Claude.
      await click(".conn-row.add button", "Add");
      await type('.conn-server input[aria-label="Server address"]', `${mockBase}/broke/v1`);
      await type('.conn-server input[aria-label="Server model"]', "broke-model");
      await type('.conn-server input[aria-label="Server name"]', "Broke AI");
      await click(".conn-server button.go", "Save and turn on");
      await waitFor("broke check", async () =>
        evalJs(`[...document.querySelectorAll('.conn-row[data-kind="compatible"]')].some((r) => r.textContent.includes("Broke AI") && /402/.test(r.textContent))`),
        20000,
      );
      await click('.conn-order button[aria-label="Ask Broke AI earlier"]');
      await waitFor("moved once", async () => (await order())[1] === "Broke AI");
      await click('.conn-order button[aria-label="Ask Broke AI earlier"]');
      await waitFor("moved first", async () => (await order())[0] === "Broke AI");
      if (JSON.stringify(await order()) !== JSON.stringify(["Broke AI", "Claude", "Mock AI"])) problems.push(`order after moving: ${await order()}`);
      await noBanner("sheet");
      await layoutCheck("full sheet");
      await shot("ai-03-sheet-connected");

      // 8. Escape closes; the button names the first connection and the fallbacks.
      await key("Esc");
      await waitFor("sheet closed", async () => (await count(".modal.connections")) === 0);
      const title = await evalJs(`document.querySelector(".ai-button")?.title`);
      if (title !== "Broke AI answers first; then Claude, Mock AI") problems.push(`button title: ${title}`);
      if ((await text()).includes("No AI connected yet")) problems.push("not-connected notice still shown");

      // 9. Ask: Broke AI is out of credits, Claude answers.
      await type(".ask-field input", "fusion");
      await key("Enter");
      await waitFor("ask chooser", async () => (await text()).includes("Ask Broke AI about fusion"));
      await key("Enter");
      await waitFor("answer", async () => (await text()).includes("Claude answer body"), 25000);
      await waitFor("answer finished", async () => !(await text()).includes("· live"), 10000);
      const t9 = await text();
      if (!t9.includes(META.title)) problems.push("answer title missing");
      if (!t9.includes("Research·Claude")) problems.push("answer does not say Claude wrote it");
      await noBanner("answer");
      await shot("ai-04-answer-after-fallback");

      // 10. Reload keeps everything.
      await win.loadURL(appUrl);
      await waitFor("button after reload", async () => (await evalJs(`document.querySelector(".ai-button.live")?.textContent`)) === "Broke AI");
      const saved = JSON.parse(fs.readFileSync(path.join(configDir, "connections.json"), "utf8"));
      const kinds = saved.connections.map((c) => `${c.kind}:${c.enabled}`).join(",");
      if (kinds !== "compatible:true,codex-cli:false,claude-cli:true,compatible:true") problems.push(`saved: ${kinds}`);
      if (JSON.stringify(saved).includes("sk-test-not-real")) problems.push("removed key still in the settings file");
      if (saved.connections.some((c) => "hasKey" in c || "keyHint" in c || "name" in c)) problems.push("display fields written to the settings file");

      await sleep(300);
      return problems.length ? 1 : 0;
    } catch (err) {
      problems.push(String(err.stack || err));
      try {
        await shot("ai-failure");
      } catch {}
      return 1;
    }
  })();

  if (problems.length) console.error("ui pass FAILED:\n- " + problems.join("\n- "));
  else console.log(`ui pass passed (${log.length} screenshots in scripts/shots)`);
  await vite.close();
  mock.close();
  fs.rmSync(scratch, { recursive: true, force: true });
  app.exit(exitCode);
});
