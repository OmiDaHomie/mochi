# Mochi — Private Local AI Assistant (Project Handoff)

**Workspace:** Repository root (`mochi`)
**Brand:** Mochi (pixel art rice cake, personal assistant, 100% local/private)
**Host OS:** Windows 11 (with cross-platform core)
**Runtimes:** Node.js `>= 22.5` (built-in `node:sqlite`, `node:http`, `fetch`), Python `3.11+` (optional voice), local Ollama (`http://127.0.0.1:11434`)

## 1. Architecture Overview
- **Zero cloud LLM calls:** All chat, tool calling, memory, and PC control run locally on the host PC.
- **Local-first networking:** Defaults to `127.0.0.1:8787` (single-port server serving both API and built PWA).
- **Desktop app launcher:** Electron wrapper (`desktop/main.cjs`) and `start-mochi.ps1` start the server (`8787`) and open Mochi in a standalone app window.

## 2. File Map

### Frontend PWA (`src/`)
- `src/brand.ts` — Single-source brand config (`BRAND = { name: 'Mochi', tagline, modelBadge }`).
- `src/types.ts` — Shared types (`AppSettings`, `ConnectionStatus`, `OllamaModel`, `ChatMessage`, `ChatThread`, `GeneratedImage`, `DockTab`).
- `src/hooks/useWorkspace.ts` — Notes, tasks, reminders and routines on the PC. Anything made while the PC is out of reach stays on the device and is sent later. `src/hooks/useLiveEvents.ts` follows the server's event stream: Live mode, emergency stop, notifications.
- `src/lib/threadSync.ts` — Merges the chats on this device with the server's.
- `src/components/UpdateSection.tsx`, `src/lib/updateClient.ts` — The Updates panel in Settings.
- `src/App.tsx` — Main shell: saved settings and chats, chat sync, sending and stopping replies, answering questions, four screens (`Chat`, `Notes`, `Tasks`, `Settings`).
- `src/components/ChatView.tsx` — Claymorphic chat stream, thinking indicator, live `tok/s`, quick action chips, floating capsule composer (`+` attach image, Sparkles Imagine mode, Web Speech API mic).
- `src/components/LiveCards.tsx` — Claymorphic renderers for all 8 card types (`timeline`, `places`, `checklist`, `summary`, `comparison`, `image`, `approval`, `task-progress`) with Save to Tasks & Save to Notebook.
- `src/components/RichCards.tsx` — Seeded `JapanAlbumCard`, expandable `KyotoMapCard` modal, `GeneratedImageCard` (download + lightbox).
- `src/components/SettingsView.tsx` — Ollama Connection, Home-PC Agent Server (URL, token, health), Google Calendar OAuth connect card, Model Picker, Local Mobile toggles, PWA Install guide.
- `src/components/Sidebar.tsx`, `TodayPanel.tsx` — navigation, chats and today's tasks in PC-sized windows. `BottomDock.tsx` and `SidebarDrawer.tsx` do the same job on phones.
- `src/components/MuseAvatar.tsx` — plays the pixel mascot. `scripts/mascot.py` draws its sheets and the app icons.
- `src/lib/cardProtocol.ts` — `MuseReply` (`{ say, cards, chips }`), 8-type `Card` union, hand-written `parseMuseReply()` validator.
- `src/lib/persona.ts` — `buildSystemPrompt(brandName, memory?)` enforcing 1–3 sentence warm assistant persona & card-first JSON.
- `src/lib/agentClient.ts` — SSE client for Home-PC Agent Server (`streamAgentChat`, `respondToApproval`, `checkServerHealth`, `stopAgentRun`, models, threads).
- `src/lib/ollama.ts` — Direct Ollama client (`think: false`, `keep_alive: '30m'`, `num_predict: 512`).
- `src/lib/imageGen.ts` — `/imagine` & `/img` parser + local A1111/Forge/OpenAI-compatible image gen with pastel claymorphic SVG fallback.
- `src/lib/storage.ts` — IndexedDB (`idb-keyval`) + `localStorage` fallback + legacy `100.82.44.12` migration.

### Home-PC Agent Server (`server/src/`)
- `server/src/toolGate.ts`, `contentTrust.ts` — The one gate every model-requested action passes, and the rules for when content the user didn't write forces an approval.
- `server/src/loyal.ts`, `scripts/loyal.mjs` — Optional Loyal 6GB model: starts and stops its llama.cpp engine, and the installer. Used when `MODEL=loyal-6gb`.
- `server/src/phoneAccess.ts` — Optional second listener (port + 1) for phones on the home network, with its own revocable token. UI: `src/components/PhoneSection.tsx`.
- `server/src/updater.ts`, `scripts/update.mjs` — `/update/*` routes, and the script that updates a closed Mochi and starts it again.
- `server/src/runs.ts` — Replies in progress, so Stop ends them. `settings.ts` — Choices made in the app (safety, mode, model), kept in `server/settings.json`.
- `server/src/voiceWorker.ts` — Whisper worker process, split out of `server.ts`.
- `server/src/main.ts`, `config.ts`, `db.ts`, `server.ts` — Node 26 built-in `node:http`/`https` + `node:sqlite` (`threads`, `messages`, `approvals`, `memory`, `proactive_feed`, `reminders`, `notes`, `workspace_tasks`, `routines`), Bearer auth, CORS, single-port PWA static serving. The older `tasks`, `artifacts` and `goals` tables are only read once, to move what was in them to Tasks and Notes.
- `server/src/agent.ts`, `ollama.ts`, `tools.ts`, `memoryFiles.ts` — Fast command router hook → bounded 6-step Ollama tool loop (flattened `emit_card`, calendar, Gmail, web search, reminders, PC tools) → approval pause/resume → `parseMuseReply` + 1 repair retry. Auto-extracts concise user preferences into SQLite `memory` and loads optional Markdown memory files (`server/memory/IDENTITY.md`, `USER.md`, `MEMORY.md`).
- `server/src/reminders.ts` — Recurring reminders (`none`/`daily`/`weekly`), checked every minute.
- `server/src/calendar.ts`, `gmail.ts`, `telegram.ts`, `proactive.ts`, `notifier.ts` — Google Calendar v3 & Gmail v1 REST + OAuth2 clients, optional `TELEGRAM_BOT_TOKEN` long-polling bot (strict `TELEGRAM_ALLOWED_CHAT_ID` + `/kill`), optional 08:00 briefing (`MORNING_BRIEFING=1`), calendar notices every 15 minutes at most once each, optional `ntfy` push.
- `server/src/pc/platform.ts`, `windows.ts`, `safety.ts`, `router.ts`, `browser.ts` — `PlatformAdapter` + Windows native adapter (Win32 APIs, zero shell injection), DuckDuckGo `searchWeb` + SSRF-guarded `fetchWebpage`, hard blocklist (password managers & banking), allowlist, approval-required tools, `trustedTools`, global kill switch (`/pc/kill`), JSONL audit log (`logs/actions.log`), `<1ms` fast deterministic router.

### Local Voice Layer (`voice/`)
- `voice/voice_daemon.py`, `platform_audio.py`, `test_voice.py` — 100% local wake-word / push-to-talk (`Ctrl+Shift+Space`) & kill-switch (`Ctrl+Shift+K`) daemon with RMS silence detection, offline `faster-whisper` STT, and native Windows SAPI TTS.

## 3. Security & HTTPS Controls (Work Order #1 Verified)
- **Strict `Host` allowlist & CORS:** Validates `req.headers.host` against `127.0.0.1`, `localhost`, `BIND`, and optional `PUBLIC_HOST` (`403` on mismatch) to block DNS rebinding; enforces `Origin` allowlist (`403`), `Content-Type: application/json` (`415`), 25 MB limit (`413`), and timing-safe Bearer auth (`.device-token` auto-generated on loopback).
- **Google OAuth CSRF & Session Nonce:** No `?token=` query auth; `POST /auth/google/start-session` issues a 60s one-time `nonce` for `/auth/google/start`, which issues a 10-min one-time `state` verified on `/auth/google/callback` (`400` on invalid/missing).
- **DNS-Resolved SSRF & Untrusted-Web Escalation:** `fetchWebpage` resolves hostnames via `dns.lookup(..., { all: true })` and rejects private/loopback/link-local/CGNAT IPs (`redirect: 'error'`) plus blocked domains; untrusted content in the model's context forces approval before any `pc_*` tool, across turns.
- **PC Safety Guards:** Permanent blocklist for password managers & banking apps (`DEFAULT_BLOCKED_APPS`), blocked destructive key combos (`%{F4}`, `^+{ESC}`, `^%{DEL}`), foreground-window check refusing `screenshot()` when a blocked app is focused, per-tool `trustedTools`, and global kill switch (`/pc/kill`).
- **Optional Single-Port HTTPS:** Setting `TLS_CERT` + `TLS_KEY` enables `https.createServer` on the same single port and switches default `corsOrigin`/OAuth scheme to `https://`. *(Windows DPAPI secret encryption deferred.)*

## 4. Local LLM Notes
- `qwen3.5:9b` (`think: false`, `keep_alive: '30m'`) is the default model for fast local tool calling and concise responses.

## 5. Checks
- `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd run test:all`, `python -m unittest voice/test_voice.py`.
- `npm.cmd run e2e` clicks through the built app in Chrome (`server/e2e/run.ts`).
- `server/test/safety-gate.test.ts` runs every `pc_*` and `browser_*` tool in each refused state. A new tool is covered automatically.
- `server/test/updater.test.ts` runs `scripts/update.mjs` against scratch git repositories, including the roll-back.

## 6. Known Gaps
1. **DNS rebinding:** `fetchWebpage` checks the resolved address, then `fetch` resolves the name again. Pinning the checked address would close the gap.
2. **Kill switch:** it ends model generation, PowerShell actions and the agent loop. A browser click already waiting inside Playwright can still finish (8s limit).
