// Real-browser walk of Helix's AI connections, run inside Electron.
//   xvfb-run -a electron --no-sandbox scripts/ui-pass.mjs
// Starts the dev server with a throwaway settings folder and a local mock AI
// server, then uses the app the way a person would: connect an AI in the
// sheet, test it, ask a question, add a broke connection above it and check
// Helix falls through. Fails on console errors/warnings, failed requests,
// error banners or anything missing from the screen.
import { app, BrowserWindow, session } from "electron";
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
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "helix-ui-"));

for (const k of ["XAI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENROUTER_API_KEY", "HELIX_MODEL"]) {
  delete process.env[k];
}
process.env.HELIX_CONFIG_DIR = configDir;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ mock AI + web
let mockBase = "";
const META = {
  title: "Fusion is still a lab result",
  verdict: "Net electricity to a grid has not happened yet.",
  holds: ["Ignition-class shots have been repeated."],
  fails: ["Grid power this decade is not established."],
  tensions: ["Private timelines versus public physics."],
  followups: ["Which plant would be first?"],
  nextTabs: [],
};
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
      if (/connection check/.test(sys)) {
        send("ready");
      } else if (/Scout/.test(sys)) {
        send("**Thesis:** the page is a test page.");
      } else {
        send(`«helix»${JSON.stringify(META)}«/helix»\n`);
        send(`Mock answer body, grounded in [[1]](${mockBase}/page/1).`);
      }
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    if (url === "/search") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<div class="result"><a class="result__a" href="${mockBase}/page/1">Fusion lab report</a><a class="result__snippet">Shots repeated.</a></div>`);
      return;
    }
    if (url.startsWith("/page/")) {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><head><title>Fusion lab report</title></head><body><article><h1>Fusion lab report</h1><p>Ignition-class shots were repeated this year. No plant has delivered net electricity to a grid.</p></article></body></html>");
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

// ------------------------------------------------------------ walk
const problems = [];
const log = [];
let win;

async function evalJs(code) {
  return win.webContents.executeJavaScript(code, true);
}
async function text() {
  return evalJs("document.body.textContent");
}
async function waitFor(what, test, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return;
    await sleep(120);
  }
  const t = await text().catch(() => "");
  throw new Error(`timed out waiting for ${what}. Screen:\n${t.slice(0, 1200)}`);
}
async function shot(name) {
  // A hidden window paints lazily; force a fresh frame before capturing.
  win.webContents.invalidate();
  await evalJs("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await sleep(150);
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(shots, `${name}.png`), img.toPNG());
  log.push(`shot ${name}`);
}
/** Click the first element matching selector whose text includes needle. */
async function click(selector, needle = "") {
  const ok = await evalJs(`(() => {
    const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const el = els.find((e) => (e.innerText || e.value || "").includes(${JSON.stringify(needle)}));
    if (!el || el.disabled) return false;
    el.scrollIntoView({ block: "center" });
    el.click();
    return true;
  })()`);
  if (!ok) throw new Error(`could not click ${selector} "${needle}"`);
  await sleep(80);
}
/** Type into an input the way React sees it, then focus it. */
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
async function noBanner(where) {
  const errs = await evalJs(`[...document.querySelectorAll(".err")].map((e) => e.innerText)`);
  if (errs.length) problems.push(`${where}: error banner shown: ${errs.join(" | ")}`);
}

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

      // 1. Fresh start: demo orbit, pill invites connecting.
      await win.loadURL(appUrl);
      await waitFor("home", async () => (await text()).toLowerCase().includes("read the web"));
      await waitFor("demo pill", async () => (await text()).includes("Demo orbit"));
      const pillTitle = await evalJs(`document.querySelector(".demo-pill")?.title`);
      if (pillTitle !== "Connect an AI subscription or API key") problems.push(`demo pill title: ${pillTitle}`);
      if ((await text()).includes("Grok live")) problems.push("Grok wording still on a fresh install");
      await shot("ai-01-home-demo");

      // 2. Open the sheet from the pill.
      await click(".demo-pill");
      await waitFor("connections sheet", async () => (await text()).includes("Connect your AI"));
      const t2 = await text();
      for (const want of ["Subscriptions", "API keys and other servers", "Claude", "ChatGPT", "Grok", "Gemini", "OpenRouter", "Other"]) {
        if (!t2.includes(want)) problems.push(`sheet missing "${want}"`);
      }
      if (/give helix a grok key/i.test(t2)) problems.push("old Grok-key dialog still shown");
      const spill = await evalJs(`(() => {
        const out = [];
        const sheet = document.querySelector(".modal.connections");
        if (sheet.scrollWidth > sheet.clientWidth + 1) out.push("sheet scrolls sideways");
        for (const card of document.querySelectorAll(".conn-add")) {
          const box = card.getBoundingClientRect();
          for (const el of card.querySelectorAll("b, span")) {
            const r = el.getBoundingClientRect();
            if (r.right > box.right + 1) out.push("text spills out of " + card.innerText.split("\\n")[0]);
          }
        }
        return out;
      })()`);
      for (const s of spill) problems.push(`layout: ${s}`);
      await shot("ai-02-sheet-empty");

      // 3. Add an OpenAI-compatible server through the editor.
      await click(".conn-add", "Other");
      await waitFor("editor", async () => (await count(".conn-editor")) === 1);
      await type('.conn-editor input[placeholder="http://127.0.0.1:11434/v1"]', `${mockBase}/ok/v1`);
      await waitFor("model list from the server", async () =>
        (await evalJs(`[...document.querySelectorAll(".conn-editor datalist option")].map(o=>o.value).join(",")`)).includes("mock-llm"),
      );
      await type('.conn-editor input[placeholder="e.g. Llama on this PC"]', "Mock AI");
      const modelSel = '.conn-editor input[list^="models-"]';
      await type(modelSel, "mock-llm");

      // Enter in a sheet field must not open a thread behind the sheet.
      const tabsBefore = await count(".tab");
      await key("Enter");
      if ((await count(".tab")) !== tabsBefore) problems.push("Enter in the connections sheet opened a new tab");
      if (!(await text()).includes("Connect your AI")) problems.push("Enter in the connections sheet closed it");

      // 4. Test it.
      await click(".conn-actions button", "Test");
      await waitFor("test result", async () => (await count(".conn-note.ok, .conn-note.warn")) > 0, 20000);
      const note = await evalJs(`document.querySelector(".conn-note.ok, .conn-note.warn")?.innerText`);
      if (!/^Ready · mock-llm/.test(note || "")) problems.push(`test said: ${note}`);
      await noBanner("sheet");
      await shot("ai-03-sheet-tested");

      // 5. Done: the pill names the connected AI.
      await click(".modal .btn.primary", "Done");
      await waitFor("live pill", async () => (await text()).includes("Mock AI live"));
      if (await count(".modal.connections")) problems.push("sheet stayed open after Done");
      const t5 = await text();
      if (!t5.includes("Mock AI is the other strand")) problems.push("home lede does not name the connected AI");

      // 6. Ask a question from the home page.
      // One word could be a site or a question: Enter opens the Ask-or-Go chooser.
      await type('.ask-field input', "fusion");
      await key("Enter");
      await waitFor("ask chooser", async () => (await text()).includes("Ask Mock AI about fusion"));
      if (!(await text()).includes("Research with Helix's web search")) problems.push("ask chooser does not say how the AI reaches the web");
      await shot("ai-04a-ask-chooser");
      await key("Enter");
      await waitFor("answer", async () => (await text()).includes("Mock answer body"), 25000);
      await waitFor("answer finished", async () => !(await text()).includes("· live"), 10000);
      const t6 = await text();
      if (!t6.includes(META.title)) problems.push("answer title from metadata missing");
      if (!t6.includes("Mock AI · mock-llm")) problems.push("answer does not say which AI wrote it");
      if (!t6.includes("What holds")) problems.push("holds/fails board missing");
      const sources = await evalJs(`[...document.querySelectorAll(".source .host")].map(e=>e.innerText)`);
      if (!sources.some((h) => h.includes("127.0.0.1"))) problems.push(`sources missing: ${JSON.stringify(sources)}`);
      const lastAsk = asked[asked.length - 1];
      if (!/Live web results gathered by Helix/.test(lastAsk?.user || "")) problems.push("Helix search results were not handed to a model without web search");
      if (/On X\*\*/.test(lastAsk?.sys || "")) problems.push("prompt asked a non-X model for an On X section");
      await noBanner("answer");
      await shot("ai-04-answer");

      // 7. Scout on the answer (Split Mind).
      await click(".answer-actions .btn", "Scout");
      await waitFor("scout reply", async () => (await text()).includes("the page is a test page"), 15000);

      // 8. Put a connection that is out of credits first; Helix must fall through.
      await click(".live-pill");
      await waitFor("sheet again", async () => (await text()).includes("Connect your AI"));
      if ((await count(".conn-row")) !== 1) problems.push(`saved connections after reopen: ${await count(".conn-row")}`);
      await click(".conn-add", "Other");
      await type('.conn-row.open .conn-editor input[placeholder="http://127.0.0.1:11434/v1"]', `${mockBase}/broke/v1`);
      await type('.conn-row.open .conn-editor input[placeholder="e.g. Llama on this PC"]', "Broke AI");
      await type('.conn-row.open .conn-editor input[list^="models-"]', "broke-model");
      await click(".conn-row.open .conn-actions button", "Close");
      await click(".conn-row:last-child .conn-actions button[title='Move up']");
      const order = await evalJs(`[...document.querySelectorAll(".conn-who b")].map(e=>e.innerText)`);
      if (order.join(",") !== "Broke AI,Mock AI") problems.push(`order after move up: ${order}`);
      await click(".conn-row:first-of-type .conn-actions button", "Test");
      await waitFor("broke test result", async () => (await count(".conn-row:first-of-type .conn-note")) > 0, 20000);
      const brokeNote = await evalJs(`document.querySelector(".conn-row:first-of-type .conn-note")?.innerText`);
      if (!/402/.test(brokeNote || "") || !/credits/i.test(brokeNote || "")) problems.push(`broke test said: ${brokeNote}`);
      await shot("ai-05-broke-first");
      await click(".modal .btn.primary", "Done");
      await waitFor("pill shows first connection", async () => (await text()).includes("Broke AI live"));
      const fallbackTitle = await evalJs(`document.querySelector(".live-pill")?.title`);
      if (fallbackTitle !== "Broke AI answers first; then Mock AI") problems.push(`pill title: ${fallbackTitle}`);

      const before = asked.length;
      await type(".omnibox input, header input", "what changed in fusion this year");
      await key("Enter");
      await waitFor("fallback answer", async () => asked.length > before && (await text()).includes("Mock answer body") && (await text()).includes("Mock AI · mock-llm"), 25000);
      await waitFor("fallback finished", async () => !(await text()).includes("· live"), 10000);
      await noBanner("fallback answer");
      await shot("ai-06-fallback-answer");

      // 9. Reload: the connections are still there.
      await win.loadURL(appUrl);
      await waitFor("pill after reload", async () => (await text()).includes("Broke AI live"));

      // 10. Escape closes the sheet and keeps what was changed.
      await click(".live-pill");
      await waitFor("sheet for escape", async () => (await text()).includes("Connect your AI"));
      await evalJs(`document.querySelectorAll(".conn-switch input")[1].click()`);
      await key("Esc");
      await waitFor("sheet closed by Escape", async () => (await count(".modal.connections")) === 0);
      await waitFor("change kept after Escape", async () =>
        (await evalJs(`document.querySelector(".live-pill")?.title`)) === "Broke AI answers",
      );

      // The saved file must hold the settings and no stray fields.
      const saved = JSON.parse(fs.readFileSync(path.join(configDir, "connections.json"), "utf8"));
      if (saved.connections.length !== 2) problems.push(`saved ${saved.connections.length} connections`);
      if (saved.connections.some((c) => "hasKey" in c || "keyHint" in c)) problems.push("display fields written to the settings file");

      await sleep(400);
      return problems.length ? 1 : 0;
    } catch (err) {
      problems.push(String(err.stack || err));
      try {
        await shot("ai-failure");
      } catch {}
      return 1;
    }
  })();

  if (problems.length) {
    console.error("ui pass FAILED:\n- " + problems.join("\n- "));
  } else {
    console.log(`ui pass passed (${log.length} screenshots in scripts/shots)`);
  }
  await vite.close();
  mock.close();
  fs.rmSync(configDir, { recursive: true, force: true });
  app.exit(exitCode);
});
