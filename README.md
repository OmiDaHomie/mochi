# Mochi — Private Local AI Assistant

**Everything stays home.** Mochi is a 100% local personal AI assistant for Windows + PWA powered by [Ollama](https://ollama.com). Chat, tool calling, memory, reminders, goals, browser automation, voice input/output, and Windows PC control all run on your own machine with zero cloud LLM calls and zero telemetry.

## Meet the 9 Flavour Themes

Every theme switches both the app palette and Mochi's matching claymorphic sprite automatically:

| Kinako | Pistachio | Chocolate |
| :---: | :---: | :---: |
| <img src="public/mochi-kinako.jpg" width="140" alt="Kinako Mochi" /> | <img src="public/mochi-pistachio.jpg" width="140" alt="Pistachio Mochi" /> | <img src="public/mochi-chocolate.jpg" width="140" alt="Chocolate Mochi" /> |
| **Crème Brûlée** | **Midnight** | **Strawberry** |
| <img src="public/mochi-creme-brulee.jpg" width="140" alt="Crème Brûlée Mochi" /> | <img src="public/mochi-midnight.jpg" width="140" alt="Midnight Mochi" /> | <img src="public/mochi-strawberry.jpg" width="140" alt="Strawberry Mochi" /> |
| **Matcha** | **Taro** | **Sesame** |
| <img src="public/mochi-matcha.jpg" width="140" alt="Matcha Mochi" /> | <img src="public/mochi-taro.jpg" width="140" alt="Taro Mochi" /> | <img src="public/mochi-sesame.jpg" width="140" alt="Sesame Mochi" /> |

## Key Features

- **Kinako Hearth UI (PWA + Desktop):** Unified chat, SQLite-backed **Notes & Ideas** (with `All / Notes / Ideas` filter, tags, pin, promote to task, Undo delete) and **Tasks** (quick-add, priority, due date, inline edit, Undo delete), **`Ctrl+K` Command Palette**, 8 structured card renderers, and **9 flavour themes with matching claymorphic Mochi sprites** (`Kinako`, `Pistachio`, `Chocolate`, `Crème Brûlée`, `Midnight`, `Strawberry`, `Matcha`, `Taro`, `Sesame`).
- **Deterministic Fast Command Router:** Sub-millisecond local routing for common PC commands (app launch/focus, media controls, system info, time, URLs) with zero LLM latency.
- **Playwright Browser Automation + SSRF Guard:** Read, search, and interact with public webpages while blocking private/loopback/link-local/CGNAT IPs (including DNS-resolved and redirect targets) and password/banking domains.
- **Windows PC Control + Safety Gate:** App allowlist, permanent hard-blocklist for password managers & banking apps, approval-gated destructive actions, per-tool Trusted / Turbo Mode, JSONL audit log, and an instant global Kill Switch.
- **Local Voice Layer (`voice/`):** Optional push-to-talk (`Ctrl+Shift+Space`) or wake-word daemon using offline `faster-whisper` STT, RMS silence detection, native Windows SAPI TTS, and a global `Ctrl+Shift+K` Kill Switch.
- **Electron Desktop App (`desktop/`):** Single-port launcher with system tray, auto-started local server, standalone window, and **Mochi Live** floating command bar + capture-proof screen overlay.
- **Proactive Engine & Optional Connectors:** Daily 08:00 Open-Meteo Morning Briefing, 15-minute calendar conflict watcher, recurring reminders, multi-step goals, document uploads (`.txt`/`.md`/`.csv`/`.json`), plus optional Google Calendar/Gmail OAuth, `ntfy` push, and Telegram bot.

## Mochi Live & Dual-Monitor Gaming Workflow

Mochi Live lets you control a second monitor (browser, guides, music, notes) by voice or text without alt-tabbing out of a fullscreen game on your primary monitor:

- **`Alt+Space`** — Toggle Mochi Live bar (uses non-focus-stealing `showInactive()` when parked on Monitor 2).
- **`Alt+Shift+M`** — Cycle target monitor (`M1` ↔ `M2`) for both the Live Bar and Mochi's Playwright browser (persisted in **Settings → Window & Monitor Placement**).
- **`PageDown`** *(or `Alt+Shift+V`)* — Toggle local `faster-whisper` voice capture on/off from any fullscreen game.
- **`Ctrl+Shift+K`** *(or double-`Esc`)* — Instant Kill Switch + clear screen annotations.
- **`Ctrl+K`** — Quick-jump Command Palette (tabs, notes, tasks, saved routines, Live Bar toggle).
- **`Observe | Guide | Assist | Act` modes** — Read/OCR only, numbered highlight walkthrough, collaborative control (default), or multi-step execution.
- **Live Assist Subsystems (`server/src/live/`):** Adaptive in-memory screen awareness, `Windows.Media.Ocr` fallback + opt-in local `gemma4:12b` VLM hook, instant context/reference resolver, `<1ms` interruption & steering controller, multi-signal UIA verification & undo stack, per-app permission matrix, lock-screen suspension, Teach-by-Demonstration semantic recorder, proactivity slider, and voice barge-in helper.

## Architecture

```mermaid
flowchart LR
  UI["Mochi PWA / Electron Desktop"] -->|HTTPS/HTTP + Bearer + SSE| Server["Node.js Agent Server (:8787)"]
  Voice["Local Voice Daemon (Whisper + SAPI)"] -->|POST /chat + Bearer| Server
  Server -->|Fast Router <1ms| PC["Windows Adapter & Safety Gate"]
  Server -->|Tool Loop| Ollama["Local Ollama (:11434, qwen3:14b)"]
  Server -->|Playwright + SSRF Guard| Web["Public Web"]
  Server -->|node:sqlite| DB["SQLite (threads, memory, tasks, goals, reminders)"]
  Server -.->|Optional OAuth / Push| Ext["Google Calendar / Gmail / ntfy / Telegram"]
```

## Security Model

- **Localhost-by-default & Bearer Auth:** Binds to `127.0.0.1:8787` with an auto-generated 32-byte `.device-token` checked via `timingSafeEqual`. Non-loopback `BIND` requires an explicit `DEVICE_TOKEN`.
- **Host, Origin & Content-Type Enforcement:** Validates `Host` against `127.0.0.1`, `localhost`, `BIND`, and `PUBLIC_HOST` (`403` on mismatch), enforces `Origin` allowlists, and requires `application/json` on mutations.
- **Optional Single-Port HTTPS:** Set `TLS_CERT` and `TLS_KEY` to serve both API and PWA over HTTPS on the same port.
- **Untrusted-Web Escalation & Blocklists:** Reading untrusted web content forces user approval before any `pc_*` tool in the same turn; password managers, banking sites, and destructive key combos (`%{F4}`, `^+{ESC}`, `^%{DEL}`) are blocked.

## Prerequisites

- **Node.js** `>= 22.5` (uses built-in `node:sqlite`, `node:http`, `fetch`)
- **Ollama** running locally with a tool-calling model:
  ```powershell
  ollama pull qwen3:14b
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

## Testing

```powershell
# Run PWA + Server TypeScript checks and Vitest suites
npm.cmd run typecheck
npm.cmd run test:all

# Run Voice daemon unit tests (Python standard library only)
python -m unittest voice/test_voice.py

# Run Live Assist end-to-end evaluation suite (12/12 scenarios)
node server/node_modules/tsx/dist/cli.mjs server/scripts/live-eval.ts
```

Verified status: **117/117 automated tests passing** (`24` PWA + `76` server + `17` voice), **12/12 `live-eval` scenarios passing** (`0` false successes, `0` post-stop actions, `0` unapproved consequential actions).

## Roadmap

- **Office adapters:** Structured local readers/writers for Word, Excel, and PowerPoint workflows.
- **Full per-state sprite packs:** Add `typing`, `happy`, `listening`, and `sleeping` expressions for each of the 9 flavour themes.
- **Live hardware benchmarks:** End-to-end measurements for `Windows.Media.Ocr`, `gemma4:12b` ↔ `qwen3:14b` VRAM swap, and hands-free voice barge-in.

## License

[MIT](LICENSE)
