# Helix

A research browser that works with the AI you already pay for. One strand is the web. The other is your AI: Claude, ChatGPT, Grok, Gemini, Cursor, or any model you have API credits for.

## Download for Windows

Get the latest `.exe` from **[Releases](https://github.com/shawnwklein/helix-browser/releases/latest)**:

- **Helix-*-portable.exe** — no installer. Download and run.
- **Helix-Setup-*.exe** — optional installer (Start Menu + desktop shortcut).

Windows SmartScreen may warn because the build is unsigned. Choose **More info → Run anyway**.

Click **Connect AI** (top right) to turn on a subscription or paste an API key. Without one, Helix shows demo answers.

## Connect your AI

Helix asks your connections top to bottom. If one is out of credits, over its usage limit or signed out, Helix says so in one line and asks the next one, so an answer still arrives.

**Subscriptions** use the vendor's own app, signed in as you, so your plan pays — no API key needed:

| Subscription | App Helix uses | Sign in once with |
| --- | --- | --- |
| Claude Pro / Max | Claude Code | `claude` |
| ChatGPT Plus / Pro / Business | Codex CLI | `codex login` |
| SuperGrok / X Premium | Grok CLI | `grok login` |
| Google AI Pro / Google account | Gemini CLI | `gemini` |
| Cursor | Cursor Agent | `cursor-agent login` |

**API keys and credits**: xAI, OpenAI, Anthropic, Google Gemini, OpenRouter (any model), and any OpenAI-compatible server — Ollama or LM Studio on your own PC, DeepSeek, Groq, Mistral, Together.

| Connection | Live web | X search |
| --- | --- | --- |
| xAI (Grok) API | yes | yes |
| OpenAI, Anthropic, Gemini, OpenRouter APIs | yes (their own search tool) | — |
| Claude / ChatGPT / Grok / Gemini / Cursor subscriptions | yes (the app's web search) | — |
| Ollama, LM Studio and other compatible servers | Helix searches for them in a hidden browser window (Wikipedia in the web preview) and hands over only results that match the question | — |

Keys are stored encrypted with the operating system's key store (DPAPI on Windows, Keychain on macOS, libsecret on Linux) and are never handed to the browser chrome or to web pages. Environment variables (`XAI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`) work too and are never written to disk. Each connection's model is picked from the provider's live list (newest by default) or set by you.

Helix is not a search engine with a URL bar glued on, and it is not Chrome with a chat sidebar. It is a real Chromium shell (Electron `WebContentsView`) whose chrome is your AI throughout: the omnibox, the page, the session, and the argument you are in the middle of.

## The idea

Perplexity taught people to expect an answer with footnotes. That is a good habit. It is still a *visit*: you leave the web, you get a page of model-shaped text, you maybe click a source.

Helix inverts it.

- **Faces, not Chrome profiles.** Chrome opens a whole extra browser per person. Helix keeps every identity in one window: color-coded tabs, locked Chromium cookie jars (`persist:helix-face-…`). Two Outlooks, two Microsoft logins, zero window-juggling.
- **Add Outlook is one click.** Work (`outlook.office.com`) or personal (`outlook.live.com`) — each Face is a sealed session. After you sign in, Helix names the Face from the mailbox if it can.
- **Tabs are evidence.** Closing one should not close the thought.
- **The Continuum is the document.** A spine of the originating question, what holds, what fails, and the tensions still live.
- **Split Mind is two uses of your AI, not two mascots.** Scout extracts. Skeptic leaves the page and checks the load-bearing claims against the live web and X.
- **Fork is an honest opposing case.** If the original thesis is simply right, the fork is instructed to fail out loud. A browser that can always argue both sides is a debate club.
- **Echo remembers.** “You have seen this claim before.”
- **Mosaic lays the argument on a table** instead of hiding it in a tab strip.
- **X is a first-class plane** when your AI can search it (Grok via xAI), not a social afterthought.
- **Ghost Hands stay visible.** Scout / Skeptic / Numbers / Fork are actions you can see, not silent clicking.

The new-tab page is a Constellation, not a search box pretending to be a homepage. The omnibox is Ask-or-Go: a URL navigates Chromium; a thought runs your first connected AI with live web search; a single ambiguous token offers both.

## Architecture

```
Renderer (React chrome)
  ├── Constellation / Answer / Helix Reader / Mosaic
  └── Omnibox, Continuum, Split Mind, AI connections

Main process (Electron)
  ├── WebContentsView per page tab  → real Chromium
  └── OS-encrypted connection store (safeStorage)

Local API (keys never in the page world)
  ├── engine.ts      prompts, «helix» metadata, citations
  ├── router.ts      tries connections in order, falls through on credits/sign-in failures
  └── providers/     xAI + OpenAI Responses · Anthropic Messages · Gemini · OpenAI-compatible chat
                     Claude Code · Codex · Grok CLI · Gemini CLI · Cursor Agent (subscriptions)
```

Web preview (`npm run web`) uses the same chrome. Live sites that refuse to be framed fall through to **Helix Reader** (Readability extract). Desktop (`npm run desktop`) is the real Chromium surface.

## Run it

```bash
npm install
cp .env.example .env   # optional: any provider keys
npm run web            # chrome at http://localhost:5173 — or connect from the Demo orbit pill
npm run desktop        # Electron wrapping Chromium
```

With nothing connected, Helix stays in **demo orbit**: the chrome is real, the fusion starter is a canned research object that does not pretend to be live.

```bash
npm test               # intent/UX checks + provider tests (mock servers, fake CLIs)
npm run check          # typecheck + tests + build
```

## Improve Helix in a loop

A compounding loop (driven by the Grok CLI) invents UX from the real UI and pushes Faces (multi-Outlook identities) plus Grok-in-the-chrome:

```bash
./scripts/iterate-grok-improvements.sh --dry-run -n 2 --focus faces
./scripts/iterate-grok-improvements.sh --iterations 6 --focus faces --unattended --no-effort
./scripts/iterate-grok-improvements.sh -n 4 --focus faces --unattended --auto-release --no-effort
```

See [scripts/README-iterations.md](scripts/README-iterations.md). Standing rules: [scripts/ux-doctrine.md](scripts/ux-doctrine.md).

### Shortcuts

| | |
| --- | --- |
| `⌘/Ctrl L` | Focus omnibox |
| `⌘/Ctrl Enter` | Force Ask |
| `⌘/Ctrl T` / `W` | New / close tab |
| `⌘/Ctrl K` | Command palette |
| `⌘/Ctrl Shift C` | Continuum |
| `⌘/Ctrl Shift M` | Split Mind |
| `Ctrl+Shift+O` | Add work Outlook Face |
| `Ctrl+Shift+1…9` | Switch Face |
| `/outlook` `/scout` `/skeptic` `/fork` `/mosaic` `/reader` `/settings` | Omnibox commands |

## What “your AI throughout” actually means

| Surface | Your AI |
| --- | --- |
| Omnibox | Intent: go / ask / command |
| Answer tab | Your first connection + live web (and X with Grok), metadata spine, inline citations |
| Split Mind | Scout on the page; Skeptic with search tools |
| Fork | Opposing research tab, allowed to lose |
| Continuum | Findings and open questions lifted from each answer |
| Echo | Local memory of claims you have already met |
| Helix Reader | Clean document so the model has a page to hold |
| Mosaic | The continuum, spatial |
| Ghost Hands | Visible next moves, not a hidden agent |

Built as a workspace named `GrokBrowser`; it started Grok-only. The product is Helix.