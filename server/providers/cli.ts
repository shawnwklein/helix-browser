import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { CATALOG } from "./catalog";
import {
  ProviderError,
  providerError,
  type ProviderKind,
  type RawEvents,
  type RunInput,
} from "./types";

const WIN = process.platform === "win32";

/** Places the vendor installers drop their CLIs that a GUI app's PATH can miss. */
function extraDirs(): string[] {
  const h = homedir();
  const dirs = [
    path.join(h, ".local", "bin"),
    path.join(h, "bin"),
    path.join(h, ".claude", "local"),
    path.join(h, ".npm-global", "bin"),
    path.join(h, ".bun", "bin"),
    path.join(h, ".volta", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
  ];
  if (WIN) {
    const appData = process.env.APPDATA || path.join(h, "AppData", "Roaming");
    const local = process.env.LOCALAPPDATA || path.join(h, "AppData", "Local");
    dirs.push(
      path.join(appData, "npm"),
      path.join(local, "Programs", "claude"),
      path.join(local, "Microsoft", "WinGet", "Links"),
      path.join(h, ".grok", "bin"),
    );
  }
  return dirs;
}

function isFile(p: string) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Full path of a command, or undefined when it isn't on this computer. */
export function findCommand(names: string[], override?: string): string | undefined {
  if (override) {
    if (isFile(override)) return override;
    names = [override, ...names];
  }
  const exts = WIN ? [".exe", ".cmd", ".bat", ""] : [""];
  const dirs = [
    ...(process.env.PATH || "").split(path.delimiter).filter(Boolean),
    ...extraDirs(),
  ];
  for (const name of names) {
    for (const dir of dirs) {
      for (const ext of exts) {
        const p = path.join(dir, name + ext);
        if (isFile(p)) return p;
      }
    }
  }
  return undefined;
}

export function commandFor(kind: ProviderKind, override?: string) {
  const e = CATALOG[kind];
  return findCommand([e.command!, ...(e.commandAliases || [])], override);
}

/** Windows .cmd shims need the shell; quote every argument for cmd.exe. */
function winQuote(arg: string) {
  if (arg === "") return '""';
  if (!/[\s"&|<>^%()]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '""').replace(/%/g, "%%")}"`;
}

const SAFE_MODEL = /^[\w.:/@\-[\]=, ]{1,120}$/;

const CLI_RULES = `

You are answering inside the Helix browser, not a coding session. Do not read, create or edit files and do not run commands. Use only web search and web fetch when you need the live web. Do not narrate your tool use: your final message is shown to the reader exactly as written, so it must be the complete answer.`;

type Plan = {
  args: string[];
  stdin?: string;
  promptArg?: boolean;
  cleanup?: () => void;
  parser: "agent" | "codex";
};

function plan(kind: ProviderKind, input: RunInput, model?: string): Plan {
  const m = model && SAFE_MODEL.test(model) ? model : undefined;
  const system = input.system + CLI_RULES;
  const combined = `<instructions>\n${system}\n</instructions>\n\n${input.user}`;
  switch (kind) {
    case "claude-cli": {
      const dir = mkdtempSync(path.join(tmpdir(), "helix-"));
      const file = path.join(dir, "system.txt");
      writeFileSync(file, system, "utf8");
      return {
        args: [
          "-p",
          "--output-format",
          "stream-json",
          "--verbose",
          "--include-partial-messages",
          "--setting-sources",
          "",
          "--strict-mcp-config",
          "--no-session-persistence",
          "--system-prompt-file",
          file,
          "--tools",
          input.search ? "WebSearch,WebFetch" : "",
          "--allowedTools",
          "WebSearch,WebFetch",
          "--max-turns",
          "16",
          ...(m ? ["--model", m] : []),
        ],
        stdin: input.user,
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
        parser: "agent",
      };
    }
    case "codex-cli":
      return {
        args: [
          "exec",
          "--json",
          "--skip-git-repo-check",
          "--ephemeral",
          "-s",
          "read-only",
          "-c",
          // Unquoted on purpose: Codex reads a bare word as a string, and
          // quotes do not survive cmd.exe when Codex is an npm .cmd shim.
          `web_search=${input.search ? "live" : "disabled"}`,
          ...(m ? ["-m", m] : []),
          "-",
        ],
        stdin: combined,
        parser: "codex",
      };
    case "grok-cli":
      return {
        args: [
          "--output-format",
          "streaming-messages-json",
          "--include-partial-messages",
          "--max-turns",
          "16",
          ...(input.search ? [] : ["--disable-web-search"]),
          ...(m ? ["-m", m] : []),
          "-p",
          combined,
        ],
        promptArg: true,
        parser: "agent",
      };
    case "cursor-cli":
      return {
        args: [
          "-p",
          "--output-format",
          "stream-json",
          "--stream-partial-output",
          "--trust",
          ...(m ? ["--model", m] : []),
        ],
        stdin: combined,
        parser: "agent",
      };
    case "gemini-cli":
      return {
        args: ["--output-format", "stream-json", ...(m ? ["-m", m] : [])],
        stdin: combined,
        parser: "agent",
      };
    default:
      throw new Error(`${kind} is not a subscription app`);
  }
}

function toolLabel(name: string): { phase: string; label: string } {
  const n = name.toLowerCase();
  if (n.includes("fetch") || n.includes("read") || n.includes("open"))
    return { phase: "reading", label: "Reading sources…" };
  if (n.includes("x_search") || n === "x") return { phase: "searching_x", label: "Listening to X…" };
  return { phase: "searching_web", label: "Searching the live web…" };
}

/**
 * Turns the line-delimited JSON these CLIs print into text, sources and status.
 *
 * Agents sometimes write a short "let me search" line before calling a tool.
 * That text belongs to a message that ends in a tool call, so it is held back
 * until the message either proves to be the answer or turns into a tool call.
 */
export class AgentStreamParser {
  private live = false;
  private held = "";
  private sawDelta = false;
  private anyText = false;
  private lastCodexMessage = "";
  error?: string;

  constructor(
    private ev: RawEvents,
    private mode: "agent" | "codex" = "agent",
  ) {}

  get hasText() {
    return this.anyText;
  }

  private emit(text: string) {
    if (!text) return;
    this.anyText = true;
    this.ev.onText(text);
  }

  private hold(text: string) {
    if (this.live) return this.emit(text);
    this.held += text;
    if (this.held.includes("«helix»") || this.held.length > 600) {
      this.live = true;
      const h = this.held;
      this.held = "";
      this.emit(h);
    }
  }

  /** A tool call means any text held so far was a preamble, not the answer. */
  private toolCall(name: string) {
    if (!this.live) this.held = "";
    const s = toolLabel(name);
    this.ev.onStatus(s.phase, s.label);
  }

  private endMessage(stopReason?: string) {
    if (stopReason === "tool_use" && !this.live) {
      this.held = "";
      return;
    }
    const h = this.held;
    this.held = "";
    this.emit(h);
    this.live = false;
  }

  private streamEvent(e: Record<string, any>) {
    switch (e.type) {
      case "message_start":
        this.held = "";
        this.live = false;
        break;
      case "content_block_start": {
        const b = e.content_block || {};
        if (b.type === "tool_use" || b.type === "server_tool_use") this.toolCall(String(b.name || ""));
        break;
      }
      case "content_block_delta":
        if (e.delta?.type === "text_delta" && typeof e.delta.text === "string") {
          this.sawDelta = true;
          this.hold(e.delta.text);
        }
        if (e.delta?.type === "citations_delta" && e.delta.citation?.url)
          this.ev.onSource(e.delta.citation.url, e.delta.citation.title);
        break;
      case "message_delta":
        this.endMessage(e.delta?.stop_reason);
        break;
    }
  }

  line(raw: string) {
    const s = raw.trim();
    if (!s || s[0] !== "{") return;
    let j: Record<string, any>;
    try {
      j = JSON.parse(s);
    } catch {
      return;
    }
    if (this.mode === "codex") return this.codex(j);
    const type = String(j.type || "");

    if (type === "stream_event" && j.event) return this.streamEvent(j.event);
    if (/^(message_start|content_block_|message_delta)/.test(type)) return this.streamEvent(j);

    if (type === "assistant" && j.message?.content) {
      const blocks = Array.isArray(j.message.content) ? j.message.content : [];
      for (const b of blocks) {
        if (b?.type === "tool_use" && !this.sawDelta) this.toolCall(String(b.name || ""));
      }
      if (this.sawDelta) return;
      const text = blocks
        .filter((b: any) => b?.type === "text")
        .map((b: any) => b.text || "")
        .join("");
      // Cursor: partial messages carry timestamp_ms; the closing copy does not.
      if (j.timestamp_ms !== undefined) {
        this.hold(text);
        this.sawCursorDelta = true;
      } else if (!this.sawCursorDelta && !this.anyText) {
        this.held = "";
        this.emit(text);
      }
      return;
    }
    if (type === "tool_call" || type === "tool_use") {
      if (j.subtype && j.subtype !== "started") return;
      const name = j.tool_name || j.name || Object.keys(j.tool_call || {})[0] || "";
      this.toolCall(String(name));
      return;
    }
    // Gemini CLI
    if (type === "message" && j.role === "assistant" && typeof j.content === "string") {
      this.hold(j.content);
      return;
    }
    if (type === "result") {
      if (j.is_error || (j.subtype && String(j.subtype).startsWith("error"))) {
        this.error = String(j.result || j.error || j.subtype || "the app stopped with an error");
        return;
      }
      if (this.held) this.endMessage();
      if (!this.anyText && typeof j.result === "string") this.emit(j.result);
      if (!this.anyText && typeof j.response === "string") this.emit(j.response);
      return;
    }
    if (type === "error") {
      this.error = String(j.message || j.error?.message || j.error || "the app reported an error");
    }
  }

  private sawCursorDelta = false;

  private codex(j: Record<string, any>) {
    const type = String(j.type || "");
    const item = j.item || {};
    if (type === "item.started" && item.type === "web_search") {
      this.ev.onStatus("searching_web", "Searching the live web…");
    } else if (type === "item.completed" && item.type === "agent_message") {
      this.lastCodexMessage = String(item.text || "");
    } else if (type === "turn.failed") {
      this.error = String(j.error?.message || "Codex stopped with an error");
    } else if (type === "turn.completed") {
      this.finish();
    }
  }

  /** Flush whatever the agent was still holding back. */
  finish() {
    if (this.mode === "codex") {
      if (this.lastCodexMessage && !this.anyText) this.emit(this.lastCodexMessage);
      this.lastCodexMessage = "";
      return;
    }
    if (this.held) {
      const h = this.held;
      this.held = "";
      this.emit(h);
    }
  }
}

function lastUsefulLine(stderr: string) {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").trim())
    .filter((l) => l && !/^\s*at\s/.test(l) && !/^warn/i.test(l));
  const flagged = lines.filter((l) => /error|not signed|log ?in|limit|credit|quota|unauthor/i.test(l));
  return (flagged.pop() || lines.pop() || "").slice(0, 300);
}

export async function runCli(
  kind: ProviderKind,
  opts: { command?: string; model?: string },
  input: RunInput,
  ev: RawEvents,
) {
  const entry = CATALOG[kind];
  const cmd = commandFor(kind, opts.command);
  if (!cmd) {
    throw new ProviderError(
      `${entry.vendor}'s ${entry.command} isn't installed on this computer. ${entry.installHint || ""}`.trim(),
      "unavailable",
    );
  }
  const p = plan(kind, input, opts.model);
  const shell = WIN && /\.(cmd|bat)$/i.test(cmd);
  let args = p.args;
  if (shell) {
    // cmd.exe cannot carry newlines inside an argument.
    args = args.map((a) => winQuote(p.promptArg ? a.replace(/\r?\n/g, " ") : a));
  }
  const parser = new AgentStreamParser(ev, p.parser);
  let stderr = "";

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(shell ? winQuote(cmd) : cmd, args, {
        cwd: tmpdir(),
        env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
        shell,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const onAbort = () => child.kill();
      input.signal?.addEventListener("abort", onAbort, { once: true });
      let buf = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\n")) !== -1) {
          parser.line(buf.slice(0, i));
          buf = buf.slice(i + 1);
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (c: string) => {
        stderr = (stderr + c).slice(-8000);
      });
      child.on("error", (err) => reject(providerError(`${entry.name}: ${err.message}`)));
      child.on("close", (code) => {
        input.signal?.removeEventListener("abort", onAbort);
        if (buf) parser.line(buf);
        parser.finish();
        if (input.signal?.aborted) return resolve();
        if (parser.error && !parser.hasText) {
          return reject(providerError(`${entry.name}: ${parser.error}`));
        }
        if (code !== 0 && !parser.hasText) {
          const why = parser.error || lastUsefulLine(stderr) || `exited with code ${code}`;
          return reject(providerError(`${entry.name}: ${why}`));
        }
        if (!parser.hasText) {
          return reject(providerError(`${entry.name} returned no answer`));
        }
        resolve();
      });
      child.stdin.on("error", () => {
        /* the CLI may exit before reading stdin */
      });
      if (p.stdin !== undefined) child.stdin.end(p.stdin);
      else child.stdin.end();
    });
  } finally {
    p.cleanup?.();
  }
}

/** Cheap sign-in hint without starting the CLI. */
export function signInHint(kind: ProviderKind): "signed-in" | "unknown" {
  const h = homedir();
  const files: Partial<Record<ProviderKind, string[]>> = {
    "claude-cli": [path.join(h, ".claude", ".credentials.json")],
    "codex-cli": [path.join(h, ".codex", "auth.json")],
    "gemini-cli": [path.join(h, ".gemini", "oauth_creds.json")],
    "cursor-cli": [path.join(h, ".config", "cursor", "auth.json")],
  };
  return (files[kind] || []).some((f) => existsSync(f)) ? "signed-in" : "unknown";
}
