# Mochi — Private Local AI Assistant

**Everything stays home.** Mochi is a 100% local personal AI assistant for Windows + PWA powered by [Ollama](https://ollama.com). Chat, tool calling, memory, reminders, browser automation, voice input/output, and Windows PC control all run on your own machine with zero cloud LLM calls and zero telemetry.

## Meet the 9 Flavour Themes

Mochi is a grilled rice cake with a seaweed belt. Each flavour changes the app's colours and Mochi's, and every flavour has the same eight moods, from asleep to waiting for your answer. `scripts/mascot.py` draws them all.

| Kinako | Pistachio | Chocolate |
| :---: | :---: | :---: |
| <img src="public/mochi-kinako.webp" width="104" alt="Kinako Mochi" /> | <img src="public/mochi-pistachio.webp" width="104" alt="Pistachio Mochi" /> | <img src="public/mochi-chocolate.webp" width="104" alt="Chocolate Mochi" /> |
| **Crème Brûlée** | **Midnight** | **Strawberry** |
| <img src="public/mochi-creme-brulee.webp" width="104" alt="Crème Brûlée Mochi" /> | <img src="public/mochi-midnight.webp" width="104" alt="Midnight Mochi" /> | <img src="public/mochi-strawberry.webp" width="104" alt="Strawberry Mochi" /> |
| **Matcha** | **Taro** | **Sesame** |
| <img src="public/mochi-matcha.webp" width="104" alt="Matcha Mochi" /> | <img src="public/mochi-taro.webp" width="104" alt="Taro Mochi" /> | <img src="public/mochi-sesame.webp" width="104" alt="Sesame Mochi" /> |

## Key Features

- **One app for PC and phone:** Chat, with your chats and today's tasks beside it in a PC-sized window, SQLite-backed **Notes & Ideas** (with `All / Notes / Ideas` filter, tags, pin, promote to task, Undo delete) and **Tasks** (quick-add, priority, due date, inline edit, Undo delete), **`Ctrl+K` Command Palette**, 8 structured card renderers, and **9 flavour themes with matching pixel art Mochis** (`Kinako`, `Pistachio`, `Chocolate`, `Crème Brûlée`, `Midnight`, `Strawberry`, `Matcha`, `Taro`, `Sesame`).
- **Deterministic Fast Command Router:** Sub-millisecond local routing for common PC commands (app launch/focus, media controls, system info, time, URLs) with zero LLM latency.
- **Playwright Browser Automation + SSRF Guard:** Read, search, and interact with public webpages while blocking private/loopback/link-local/CGNAT IPs (including DNS-resolved and redirect targets) and password/banking domains.
- **Windows PC Control + Safety Gate:** App allowlist, permanent hard-blocklist for password managers & banking apps, approval-gated destructive actions, per-tool Trusted / Turbo Mode, JSONL audit log, and an instant global Kill Switch.
- **Local Voice Layer (`voice/`):** Optional push-to-talk (`Ctrl+Shift+Space`) or wake-word daemon using offline `faster-whisper` STT, RMS silence detection, native Windows SAPI TTS, and a global `Ctrl+Shift+K` Kill Switch.
- **Electron Desktop App (`desktop/`):** Single-port launcher with system tray, auto-started local server, standalone window, and **Mochi Live** floating command bar + capture-proof screen overlay.
- **Reminders and optional connectors:** Reminders that ring as a Windows notification and in every open Mochi, daily or weekly at the same clock time. With Google Calendar connected, one notice per upcoming meeting and a question when two overlap. Optional Gmail, Telegram bot, `ntfy` push, and a morning briefing (off by default, turn it on with `MORNING_BRIEFING=1` in `server/.env`).

## Mochi Live & Dual-Monitor Gaming Workflow

Mochi Live lets you control a second monitor (browser, guides, music, notes) by voice or text without alt-tabbing out of a fullscreen game on your primary monitor:

- **`Alt+Space`** — Toggle Mochi Live bar (uses non-focus-stealing `showInactive()` when parked on Monitor 2).
- **`Alt+Shift+M`** — Cycle target monitor (`M1` ↔ `M2`) for both the Live Bar and Mochi's Playwright browser (persisted in **Settings → Window & Monitor Placement**).
- **The sound wave button in the chat** — Press and speak, press again to send, `Esc` to cancel. Your words appear as a normal message. A recording sends itself after about a minute.
- **`PageDown`** *(or `Alt+Shift+V`)* — Toggle local `faster-whisper` voice capture on/off from any fullscreen game.
- **`Ctrl+Shift+K`** *(or double-`Esc`)* — Instant Kill Switch + clear screen annotations.
- **`Ctrl+K`** — Quick-jump Command Palette (tabs, notes, tasks, saved routines, Live Bar toggle).
- **`Observe | Guide | Assist | Act` modes** — Read only, numbered highlight walkthrough, collaborative control (default), or multi-step execution.
- **Live Assist (`server/src/live/`):** In-memory screen awareness, a controller for stop, wait and steering words, checks that a click did something, per-app rules, and suspension while the screen is locked.

## Architecture

```mermaid
flowchart LR
  UI["Mochi PWA / Electron Desktop"] -->|HTTPS/HTTP + Bearer + SSE| Server["Node.js Agent Server (:8787)"]
  Voice["Local Voice Daemon (Whisper + SAPI)"] -->|POST /chat + Bearer| Server
  Server -->|Fast Router <1ms| PC["Windows Adapter & Safety Gate"]
  Server -->|Tool Loop| Ollama["Local Ollama (:11434, qwen3.5:9b)"]
  Server -->|Playwright + SSRF Guard| Web["Public Web"]
  Server -->|node:sqlite| DB["SQLite (threads, memory, tasks, notes, reminders)"]
  Server -.->|Optional OAuth / Push| Ext["Google Calendar / Gmail / ntfy / Telegram"]
```

## Security Model

- **Localhost-by-default & Bearer Auth:** Binds to `127.0.0.1:8787` with an auto-generated 32-byte `.device-token` checked via `timingSafeEqual`. Non-loopback `BIND` requires an explicit `DEVICE_TOKEN`.
- **Host, Origin & Content-Type Enforcement:** Validates `Host` against `127.0.0.1`, `localhost`, `BIND`, and `PUBLIC_HOST` (`403` on mismatch), enforces `Origin` allowlists, and requires `application/json` on mutations.
- **Optional Single-Port HTTPS:** Set `TLS_CERT` and `TLS_KEY` to serve both API and PWA over HTTPS on the same port.
- **One gate for every action:** Each `pc_*` and `browser_*` call the model makes passes the kill switch, lock screen, Observe/Guide mode and blocklist in `server/src/toolGate.ts`, and is written to the audit log.
- **Questions show what will happen:** An approval names the window and shows the exact text, keys or value. After a yes, Mochi goes back to that window first, and does nothing if it is gone.
- **The emergency stop stays on** until someone presses Resume, and shows on every device. Turning on Mochi Live can't lift it.
- **Untrusted content:** While a web page, email, calendar entry, file, clipboard or window text is in the model's context, `pc_*` actions ask first. While any of your private data is there, so does anything that leaves the PC, unless you typed the link yourself.
- **Blocklists:** Password managers, banking sites and destructive key combos (`%{F4}`, `^+{ESC}`, `^%{DEL}`) are blocked, even in Turbo Mode.

## Prerequisites

- **Node.js** `>= 22.5` (uses built-in `node:sqlite`, `node:http`, `fetch`)
- **Ollama** running locally with a tool-calling model:
  ```powershell
  ollama pull qwen3.5:9b
  ```
- **Python** `3.11+` *(optional, for the local voice daemon in `voice/`)*

## Quickstart

```powershell
# 1. Install dependencies (root, server, desktop) and build the PWA
npm.cmd run setup

# 2. Launch the Mochi Electron desktop app (starts the server automatically)
npm.cmd run desktop
```

Or launch via PowerShell + Edge/Chrome app window:

```powershell
.\start-mochi.ps1
```

Add, choose and remove models in **Settings → Model**. Type a name from [ollama.com](https://ollama.com/search?c=tools) and Mochi downloads it. The model in use can't be removed, and models that run on Ollama's servers aren't offered, because your chats would leave the PC. The choice counts for all your devices and is remembered until you change `MODEL` in `server/.env`.

## Optional model: Loyal 6GB

[Loyal 6GB](https://huggingface.co/LoyalAI/loyal-6gb) (Apache 2.0) is a 27B model compressed to 6.2 GB. Ollama can't load it yet, so Mochi runs it in its own copy of llama.cpp, using Vulkan on AMD, NVIDIA or Intel graphics. 64-bit Windows only.

Quit Mochi, then:

```powershell
npm.cmd run loyal            # download, check and switch to it
npm.cmd run loyal -- --off   # switch back to the model you used before
```

Loyal is not the default. If an older version of Mochi was using it, Mochi downloads `qwen3.5:9b` once, tests it and switches. You can still choose Loyal in **Settings → Model**.

Mochi loads it when you start writing or talking, and frees the graphics memory after 5 minutes without a message. After the first load it keeps about 1 GB in `server/models/loyal/warm`, so later loads are quicker. That file holds only Mochi's fixed rules and tools, never your chats or memories. Set `LOYAL_IDLE_SECONDS` in `server/.env` to change that. If it doesn't start, look at `server/logs/loyal-engine.log`. To remove it, pick another model and press the bin next to Loyal in **Settings → Model**.

The engine is built from source by `.github/workflows/loyal-engine.yml` and tested there with the real model on a processor. Graphics cards are not covered by that test.

## On your phone

Your phone uses the same Mochi that runs on your PC, so the PC has to be on. Nothing is installed from an app store.

1. In Mochi on your PC, open **Settings → Mochi on your phone** and press **Turn on phone access**. If Windows asks about network access, allow **private networks**.
2. With the phone on the same Wi-Fi, scan the code with its camera.
3. In the phone's browser menu, choose **Add to Home screen**.

Phone access is off until you turn it on, and uses its own token on port 8788. Phones can chat, manage notes and tasks, approve actions and use the kill switch. Safety settings, Google credentials, updates, pairing and the PC's microphone can only be used on the PC. **Disconnect phones** signs every phone out.

This link is not encrypted, so use it only on Wi-Fi you trust. For an encrypted address that also works away from home and installs as a full-screen app, use [Tailscale](https://tailscale.com) on both devices:

1. On the PC, run `tailscale serve --bg 8787`. It prints an address such as `https://my-pc.example.ts.net`.
2. Put `PUBLIC_HOST=my-pc.example.ts.net` in `server/.env` and restart Mochi.
3. Scan the code again. It now uses that address.

On an iPhone, Home Screen apps keep their own storage, so after adding Mochi enter the server address and token once in its Settings.

## Updating

Open **Settings → Updates**, press **Check for updates**, then **Update and restart**. Mochi closes, installs the new version and opens again. Chats, notes and settings are kept, and if the new version fails to install or build, Mochi goes back to the one you had. Mochi only contacts GitHub when you press the button.

The button needs a copy made with `git clone`, on the `main` branch. From a terminal, quit Mochi and run `npm.cmd run update`.

**Copies from before the button existed** need one manual update (quit Mochi first):

```powershell
git pull
npm.cmd run setup
```

If `git pull` complains about `package-lock.json`, run `git checkout -- package-lock.json server/package-lock.json desktop/package-lock.json` and pull again. If you downloaded a ZIP, clone the repository and copy `muse.db`, `mochi-memory.json`, `.device-token`, `.env`, `credentials.json`, `token.json` and the `memory` folder (whichever exist) from the old `server` folder into the new one.

## Games, backups and crashes

- **Games:** the AI model leaves graphics memory within about 15 seconds of a full-screen game coming to the front, unless you used Mochi in the last minute. It loads again when you next ask something. `FREE_GPU_FOR_GAMES=0` in `server/.env` turns this off.
- **Backups:** once a day Mochi copies its database, notebook and settings to `server/backups` and keeps the last 7 days. If the database is damaged, Mochi goes back to the newest good copy by itself, keeps the damaged file and tells you. The copies are on the same disk, so copy that folder elsewhere to survive a broken drive.
- **Crashes:** the desktop app writes the server's messages to `server/logs/server.log`, never what you say. It restarts the server up to 3 times in 5 minutes, then shows what went wrong.

## Testing

```powershell
# Run PWA + Server TypeScript checks and Vitest suites
npm.cmd run typecheck
npm.cmd run test:all

# Click through the built app in Chrome, with a stand-in for the model
npm.cmd run build
npm.cmd run e2e

# Run Voice daemon unit tests (Python standard library only)
python -m unittest voice/test_voice.py

# Run Live Assist end-to-end evaluation suite (9 scenarios)
node server/node_modules/tsx/dist/cli.mjs server/scripts/live-eval.ts
```

Automated tests: **327** (`37` PWA and desktop + `272` server + `18` voice), plus **11** browser steps and **9** `live-eval` scenarios. CI also runs the server tests on Windows, including one that types into real windows, and lints the whole repository (`npm.cmd run lint`).

## Roadmap

- **Office adapters:** Structured local readers/writers for Word, Excel, and PowerPoint workflows.

## License

[MIT](LICENSE)
