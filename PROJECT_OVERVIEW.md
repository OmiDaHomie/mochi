# Mochi — Private Local AI Assistant (Project Handoff)

**Workspace:** Repository root (`mochi`)
**Brand:** Mochi (Kinako Hearth warm-clay personal assistant, 100% local/private)
**Host OS:** Windows 11 (with cross-platform core)
**Runtimes:** Node.js `>= 22.5` (built-in `node:sqlite`, `node:http`, `fetch`), Python `3.11+` (optional voice), local Ollama (`http://127.0.0.1:11434`)

## 1. Architecture Overview
- **Zero cloud LLM calls:** All chat, tool calling, memory, and PC control run locally on the host PC.
- **Local-first networking:** Defaults to `127.0.0.1:8787` (single-port server serving both API and built PWA).
- **Desktop app launcher:** Electron wrapper (`desktop/main.cjs`) and `start-mochi.ps1` start the server (`8787`) and open Mochi in a standalone app window.

## 2. File Map

### Frontend PWA (`src/`)
- `src/brand.ts` — Single-source brand config (`BRAND = { name: 'Mochi', tagline, modelBadge }`).
- `src/types.ts` — Shared types (`AppSettings`, `HardwareStats`, `OllamaModel`, `ChatMessage`, `ChatThread`, `GeneratedImage`, `DockTab`).
- `src/App.tsx` — Main shell: IndexedDB hydration/persistence, startup health check + auto-sync server model, SSE Agent Server routing, approval resume, 5-tab dock (`Chat`, `Notebook`, `Insights`/Proactive Feed, `Tasks`, `Widgets`).
- `src/components/ChatView.tsx` — Claymorphic chat stream, thinking indicator, live `tok/s`, quick action chips, floating capsule composer (`+` attach image, Sparkles Imagine mode, Web Speech API mic).
- `src/components/LiveCards.tsx` — Claymorphic renderers for all 8 card types (`timeline`, `places`, `checklist`, `summary`, `comparison`, `image`, `approval`, `task-progress`) with Save to Tasks & Save to Notebook.
- `src/components/RichCards.tsx` — Seeded `JapanAlbumCard`, expandable `KyotoMapCard` modal, `GeneratedImageCard` (download + lightbox).
- `src/components/SettingsView.tsx` — Ollama Connection, Home-PC Agent Server (URL, token, health), Google Calendar OAuth connect card, Model Picker, Hardware Status, Local Mobile toggles, PWA Install guide.
- `src/components/BottomDock.tsx`, `MuseAvatar.tsx`, `SidebarDrawer.tsx` — 5-icon floating dock, claymorphic Mochi SVG mascot, local thread drawer.
- `src/lib/cardProtocol.ts` — `MuseReply` (`{ say, cards, chips }`), 8-type `Card` union, hand-written `parseMuseReply()` validator.
- `src/lib/persona.ts` — `buildSystemPrompt(brandName, memory?)` enforcing 1–3 sentence warm assistant persona & card-first JSON.
- `src/lib/agentClient.ts` — SSE client for Home-PC Agent Server (`streamAgentChat`, `respondToApproval`, `checkServerHealth`, tasks, artifacts, proactive feed).
- `src/lib/ollama.ts` — Direct Ollama client (`think: false`, `keep_alive: '30m'`, `num_predict: 512`), offline demo fallback.
- `src/lib/imageGen.ts` — `/imagine` & `/img` parser + local A1111/Forge/OpenAI-compatible image gen with pastel claymorphic SVG fallback.
- `src/lib/storage.ts` — IndexedDB (`idb-keyval`) + `localStorage` fallback + legacy `100.82.44.12` migration.

### Home-PC Agent Server (`server/src/`)
- `server/src/main.ts`, `config.ts`, `db.ts`, `server.ts` — Node 26 built-in `node:http`/`https` + `node:sqlite` (`threads`, `messages`, `artifacts`, `tasks`, `approvals`, `memory`, `proactive_feed`, `reminders`, `goals`), Bearer auth, CORS, single-port PWA static serving, `GET /activity` audit log.
- `server/src/agent.ts`, `ollama.ts`, `tools.ts`, `tasks.ts`, `memoryFiles.ts` — Fast command router hook → bounded 6-step Ollama tool loop (flattened `emit_card`, calendar, Gmail, web search, reminders, goals, PC tools) → approval pause/resume → `parseMuseReply` + 1 repair retry. Auto-extracts concise user preferences into SQLite `memory` and loads optional Markdown memory files (`server/memory/IDENTITY.md`, `USER.md`, `MEMORY.md`).
- `server/src/reminders.ts`, `goals.ts`, `documents.ts` — Recurring reminders (`none`/`daily`/`weekly`) checked on proactive tick, multi-step goals tracker, and `.txt`/`.md`/`.csv`/`.json` document upload (up to 16 KB) into `artifacts`.
- `server/src/calendar.ts`, `gmail.ts`, `telegram.ts`, `proactive.ts`, `notifier.ts` — Google Calendar v3 & Gmail v1 REST + OAuth2 clients, optional `TELEGRAM_BOT_TOKEN` long-polling bot (strict `TELEGRAM_ALLOWED_CHAT_ID` + `/kill`), 08:00 Open-Meteo Morning Briefing, 15m Conflict Watcher, optional `ntfy` Android push.
- `server/src/pc/platform.ts`, `windows.ts`, `safety.ts`, `router.ts`, `browser.ts` — `PlatformAdapter` + Windows native adapter (Win32 APIs, zero shell injection), DuckDuckGo `searchWeb` + SSRF-guarded `fetchWebpage`, hard blocklist (password managers & banking), allowlist, approval-required tools, `trustedTools`, global kill switch (`/pc/kill`), JSONL audit log (`logs/actions.log`), `<1ms` fast deterministic router.

### Local Voice Layer (`voice/`)
- `voice/voice_daemon.py`, `platform_audio.py`, `test_voice.py` — 100% local wake-word / push-to-talk (`Ctrl+Shift+Space`) & kill-switch (`Ctrl+Shift+K`) daemon with RMS silence detection, offline `faster-whisper` STT, and native Windows SAPI TTS.

## 3. Security & HTTPS Controls (Work Order #1 Verified)
- **Strict `Host` allowlist & CORS:** Validates `req.headers.host` against `127.0.0.1`, `localhost`, `BIND`, and optional `PUBLIC_HOST` (`403` on mismatch) to block DNS rebinding; enforces `Origin` allowlist (`403`), `Content-Type: application/json` (`415`), 25 MB limit (`413`), and timing-safe Bearer auth (`.device-token` auto-generated on loopback).
- **Google OAuth CSRF & Session Nonce:** No `?token=` query auth; `POST /auth/google/start-session` issues a 60s one-time `nonce` for `/auth/google/start`, which issues a 10-min one-time `state` verified on `/auth/google/callback` (`400` on invalid/missing).
- **DNS-Resolved SSRF & Untrusted-Web Escalation:** `fetchWebpage` resolves hostnames via `dns.lookup(..., { all: true })` and rejects private/loopback/link-local/CGNAT IPs (`redirect: 'error'`) plus blocked domains; reading untrusted web content forces approval before any `pc_*` tool in the same turn.
- **PC Safety Guards:** Permanent blocklist for password managers & banking apps (`DEFAULT_BLOCKED_APPS`), blocked destructive key combos (`%{F4}`, `^+{ESC}`, `^%{DEL}`), foreground-window check refusing `screenshot()` when a blocked app is focused, per-tool `trustedTools`, and global kill switch (`/pc/kill`).
- **Optional Single-Port HTTPS:** Setting `TLS_CERT` + `TLS_KEY` enables `https.createServer` on the same single port and switches default `corsOrigin`/OAuth scheme to `https://`. *(Windows DPAPI secret encryption deferred.)*

## 4. Local LLM Notes
- `qwen3:8b` (`think: false`, `keep_alive: '30m'`) is the default model for fast local tool calling and concise responses.

## 5. Test & Eval Status (Work Order #4 Verified)
- **Root PWA:** `npx.cmd tsc --noEmit` (0 errors), `npm.cmd test` (**24/24 passed**, 4 files), `npm.cmd run build` clean (22 precached entries).
- **Server:** `npx.cmd tsc --noEmit` (0 errors), `npm.cmd test` (**44/44 passed**, 8 files).
- **Voice:** `python voice/test_voice.py` (**12/12 passed**).
- **Live Behavioral Eval (`qwen3:8b`, `npm.cmd run eval`):** Fast Router **16/16**, Safety Gate **8/8**, Live LLM **3/3** (avg **4,967ms**).
- **Graphify:** `graphify-out/` refreshed (**822 nodes, 1,912 edges, 42 communities**).
- **External Connectors (mock-tested; live credentials not configured on this machine):** Google Calendar OAuth, Gmail OAuth, Telegram bot (`TELEGRAM_BOT_TOKEN`), and `ntfy` push (`NTFY_TOPIC`).

## 6. Known Gaps & Next Improvements
1. **True token-by-token SSE streaming** from `server/src/ollama.ts` (currently `stream: false` until full JSON completes).
2. **Dynamic tool gating & smaller prompts** (skip sending 5 calendar tool schemas when Calendar isn't connected).
3. **PC Control Step 2 (UI):** Kill switch button, last action/transcript banner, response-time display (`ms`), per-tool Trusted Mode toggles.
4. **PC Control Step 3 (Local Voice):** Local wake word (`"Hey Puiu"` / global hotkey), silence recording, `faster-whisper` STT, local Windows SAPI/TTS with mute toggle.
5. **Register PC tools in `server/src/tools.ts`** so the LLM can chain them behind the same safety gate.
6. **Playwright browser tool** for web browsing tasks.
7. **Human-editable Markdown memory** (`memory/IDENTITY.md`, `USER.md`, `MEMORY.md`).
