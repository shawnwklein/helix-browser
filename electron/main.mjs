import {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  safeStorage,
  shell,
} from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHelixHost } from "./host.mjs";

app.commandLine.appendSwitch("no-sandbox");
app.disableHardwareAcceleration();
app.setName("Helix");
app.setAppUserModelId("com.helix.browser");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** @type {Map<string, { view: WebContentsView, partition: string }>} */
const pages = new Map();
let win = null;
let visibleTab = null;
let bounds = null;
let host = null;

function sendMeta(tabId, view) {
  if (!win) return;
  win.webContents.send("helix:page", {
    type: "navigate",
    tabId,
    url: view.webContents.getURL(),
    title: view.webContents.getTitle(),
    canGoBack: view.webContents.canGoBack(),
    canGoForward: view.webContents.canGoForward(),
  });
}

function destroyView(tabId) {
  const rec = pages.get(tabId);
  if (!rec) return;
  if (win) {
    try {
      win.contentView.removeChildView(rec.view);
    } catch {
      /* already detached */
    }
  }
  try {
    rec.view.webContents.close();
  } catch {
    /* gone */
  }
  pages.delete(tabId);
}

function activeView() {
  return visibleTab ? pages.get(visibleTab)?.view : null;
}

function effectiveBounds() {
  if (bounds && bounds.width > 10 && bounds.height > 10) return bounds;
  if (!win) return null;
  const [w, h] = win.getContentSize();
  const top = 132;
  return { x: 0, y: top, width: w, height: Math.max(80, h - top) };
}

function layout() {
  if (!win) return;
  const rec = visibleTab ? pages.get(visibleTab) : null;
  const view = rec?.view;
  const box = effectiveBounds();
  for (const [id, r] of pages) {
    const show = Boolean(view && id === visibleTab && box && box.width > 4);
    const children = win.contentView.children || [];
    const attached = children.includes(r.view);
    if (show) {
      if (attached) {
        try {
          win.contentView.removeChildView(r.view);
        } catch {
          /* restack */
        }
      }
      win.contentView.addChildView(r.view);
      r.view.setBounds(box);
      if (typeof r.view.setVisible === "function") r.view.setVisible(true);
    } else if (attached) {
      win.contentView.removeChildView(r.view);
      if (typeof r.view.setVisible === "function") r.view.setVisible(false);
    }
  }
}

function viewFor(tabId, partition) {
  const part = partition || "persist:helix-face-personal";
  let rec = pages.get(tabId);
  if (rec && rec.partition !== part) {
    destroyView(tabId);
    rec = undefined;
  }
  if (rec) return rec.view;
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      partition: part,
      backgroundThrottling: false,
    },
  });
  const ua = view.webContents
    .getUserAgent()
    .replace(/Electron\/\S+/, `Helix/${app.getVersion()}`);
  view.webContents.setUserAgent(ua);
  view.webContents.setWindowOpenHandler(({ url }) => {
    const dest = url || "";
    if (!dest || dest === "about:blank") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 980,
          height: 760,
          backgroundColor: "#0B0A09",
          autoHideMenuBar: true,
          webPreferences: { sandbox: true, partition: part },
        },
      };
    }
    if (/^https?:/i.test(dest)) {
      if (win) {
        win.webContents.send("helix:open-in-face", {
          url: dest,
          partition: part,
        });
      }
      return { action: "deny" };
    }
    shell.openExternal(dest);
    return { action: "deny" };
  });
  view.webContents.on("did-navigate", () => sendMeta(tabId, view));
  view.webContents.on("did-navigate-in-page", () => sendMeta(tabId, view));
  view.webContents.on("page-title-updated", () => sendMeta(tabId, view));
  view.webContents.on("did-finish-load", () => sendMeta(tabId, view));
  pages.set(tabId, { view, partition: part });
  return view;
}

/**
 * AI connections (API keys, chosen models) live in the user's app data folder,
 * encrypted with the operating system's key store (DPAPI on Windows, Keychain
 * on macOS, libsecret on Linux). Without OS encryption the file is still
 * private to this user.
 */
function secretStore() {
  const file = path.join(app.getPath("userData"), "connections.bin");
  const secure = safeStorage.isEncryptionAvailable();
  return {
    secure,
    where: file,
    load() {
      if (!fs.existsSync(file)) return null;
      const buf = fs.readFileSync(file);
      if (buf.subarray(0, 6).toString() === "PLAIN:") return buf.subarray(6).toString("utf8");
      return safeStorage.decryptString(buf);
    },
    save(data) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const body = secure
        ? safeStorage.encryptString(data)
        : Buffer.concat([Buffer.from("PLAIN:"), Buffer.from(data, "utf8")]);
      fs.writeFileSync(file, body, { mode: 0o600 });
    },
  };
}

/**
 * Helix's own web search for models without one (Ollama and other local or
 * OpenAI-compatible servers). Search pages give scripted requests bot checks
 * or one-word matches, so the query runs in a real hidden Chromium window with
 * its own cookie jar, reused between searches, one search at a time.
 */
let searchWin = null;
let searchQueue = Promise.resolve();
function browserSearch(query) {
  const run = async () => {
    if (!searchWin || searchWin.isDestroyed()) {
      searchWin = new BrowserWindow({
        show: false,
        webPreferences: { partition: "persist:helix-search", sandbox: true, backgroundThrottling: false },
      });
      searchWin.webContents.setAudioMuted(true);
      searchWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    }
    const wc = searchWin.webContents;
    const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en`;
    const loaded = wc.loadURL(url).catch(() => {});
    const timeout = new Promise((r) => setTimeout(r, 12000));
    await Promise.race([loaded, timeout]);
    if (searchWin.isDestroyed()) return [];
    try {
      return await wc.executeJavaScript(
        `[...document.querySelectorAll("li.b_algo")].slice(0, 8).map((li) => {
          const a = li.querySelector("h2 a");
          const p = li.querySelector(".b_caption p, p");
          return { url: a ? a.href : "", title: a ? a.textContent.trim() : "", snippet: p ? p.textContent.replace(/\\s+/g, " ").trim() : "" };
        }).filter((r) => r.url)`,
      );
    } catch {
      return [];
    }
  };
  const next = searchQueue.then(run, run);
  searchQueue = next.catch(() => {});
  return next;
}

async function resolveChromeUrl() {
  if (!app.isPackaged) {
    return process.env.HELIX_URL || "http://127.0.0.1:5173";
  }
  const { handleApi, configureStore, configureBrowserSearch } = await import("./helix-api.mjs");
  configureStore(secretStore());
  configureBrowserSearch(browserSearch);
  host = await startHelixHost({
    distDir: path.join(__dirname, "../dist"),
    handleApi,
  });
  return host.url;
}

async function createWindow() {
  const chromeUrl = await resolveChromeUrl();
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#0B0A09",
    title: "Helix",
    icon: path.join(__dirname, "../build/icon.png"),
    autoHideMenuBar: true,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    trafficLightPosition: { x: 14, y: 12 },
    frame: process.platform === "darwin",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.on("resize", layout);
  win.on("closed", () => {
    win = null;
    pages.clear();
    // The hidden search window must not keep Helix running.
    if (searchWin && !searchWin.isDestroyed()) searchWin.destroy();
    searchWin = null;
  });

  await win.loadURL(chromeUrl);
}

app.whenReady().then(async () => {
  ipcMain.on("helix:bounds", (_e, rect) => {
    bounds = rect;
    layout();
  });
  ipcMain.on("helix:hide", () => {
    visibleTab = null;
    layout();
  });
  ipcMain.on("helix:show", (_e, { tabId, url, partition, force }) => {
    const view = viewFor(tabId, partition);
    const current = view.webContents.getURL();
    const empty = !current || current === "about:blank";
    if (url && (force || empty)) view.webContents.loadURL(url);
    visibleTab = tabId;
    layout();
  });
  ipcMain.on("helix:close", (_e, tabId) => {
    destroyView(tabId);
    if (visibleTab === tabId) visibleTab = null;
  });
  ipcMain.on("helix:back", () => {
    const v = activeView();
    if (v?.webContents.canGoBack()) v.webContents.goBack();
  });
  ipcMain.on("helix:forward", () => {
    const v = activeView();
    if (v?.webContents.canGoForward()) v.webContents.goForward();
  });
  ipcMain.on("helix:reload", () => activeView()?.webContents.reload());
  ipcMain.on("helix:stop", () => activeView()?.webContents.stop());
  ipcMain.handle("helix:extract", async () => {
    const v = activeView();
    if (!v) return "";
    return v.webContents.executeJavaScript(
      "document.body && document.body.innerText ? document.body.innerText.slice(0, 24000) : ''",
    );
  });

  await createWindow();
  app.on("activate", () => {
    if (!win) void createWindow();
  });
});

app.on("window-all-closed", () => {
  host?.server.close();
  if (searchWin && !searchWin.isDestroyed()) searchWin.destroy();
  if (process.platform !== "darwin") app.quit();
});
