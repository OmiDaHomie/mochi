# Mochi Server (Home PC)

The local agent server for Mochi. It serves both the built PWA and the Agent API on a single port (`8787` by default), talking to Ollama on localhost (`11434`). Zero cloud LLM calls, zero telemetry.

## Run

```powershell
cd server
npm.cmd install
npm.cmd start   # or `npm.cmd run dev` for auto-reload
```

On loopback (`BIND=127.0.0.1`), a 32-byte `.device-token` is auto-generated if `DEVICE_TOKEN` is unset. Non-loopback binds require an explicit `DEVICE_TOKEN`.

Check health:

```powershell
$token = Get-Content .device-token -Raw
curl.exe -H "Authorization: Bearer $token" http://127.0.0.1:8787/health
```

## Environment Variables

See `.env.example` for a ready-to-copy template.

| Env | Default | Notes |
| --- | --- | --- |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Local Ollama endpoint. |
| `MODEL` | `qwen3:8b` | Local model with native tool calling. |
| `PORT` / `BIND` | `8787` / `127.0.0.1` | Single-port server bind address and port. |
| `DEVICE_TOKEN` | auto on loopback | Required when `BIND` is not `127.0.0.1`. |
| `CORS_ORIGIN` | `http(s)://<bind>:<port>` | Explicit allowed PWA origin. |
| `PUBLIC_HOST` | none | Additional allowed `Host` header hostname (e.g. LAN/Tailscale host). |
| `TLS_CERT` / `TLS_KEY` | none | Optional PEM paths to enable HTTPS on the same port. |
| `DB_PATH` | `muse.db` | SQLite database file. |
| `GOOGLE_CREDENTIALS_PATH` | `./credentials.json` | Optional Google OAuth2 client credentials JSON. |
| `GOOGLE_TOKEN_PATH` | `./token.json` | Optional Google OAuth2 token JSON. |
| `NTFY_URL` / `NTFY_TOPIC` | `https://ntfy.sh` / none | Optional ntfy server & topic for push notifications. |
| `PUBLIC_BASE_URL` | `http://127.0.0.1:8787` | Base URL for ntfy action buttons. |
| `WEATHER_LAT` / `WEATHER_LON` | `35.6762` / `139.6503` | Coordinates for Open-Meteo morning briefing weather. |
| `PROACTIVE_ENABLED` | `1` | Set to `0` to disable 08:00 briefing & 15m conflict/reminder ticks. |
| `TELEGRAM_BOT_TOKEN` | none | Optional Telegram bot token for long-polling. |
| `TELEGRAM_ALLOWED_CHAT_ID` | none | Strict single-user Telegram chat ID allowlist. |

Needs Node 22.5+ (built-in `node:sqlite`).

## API Endpoints

- **Core & Health:** `GET /health`, `POST /chat` (SSE), `GET /threads`, `GET /threads/:id`, `DELETE /threads/:id`
- **Approvals & Proactive:** `GET /approvals`, `POST /approvals/:id`, `GET /proactive/feed`, `POST /proactive/briefing`, `POST /proactive/scan`, `POST /api/actions/:id/execute`, `POST /api/actions/:id/dismiss`
- **Tasks, Reminders, Goals, Docs, Memory:** `GET/POST /tasks`, `POST /tasks/:id/cancel`, `GET/POST/DELETE /reminders`, `GET/POST/DELETE /goals`, `POST /goals/:id/steps/:idx`, `GET/POST/DELETE /artifacts`, `POST /documents`, `GET/DELETE /memory`
- **PC Control & Audit:** `GET /pc/status`, `POST /pc/safety`, `POST /pc/kill`, `POST /pc/reset-kill`, `POST /pc/speak`, `GET /activity`
- **Google OAuth:** `POST /auth/google/credentials`, `POST /auth/google/start-session`, `GET /auth/google/start`, `GET /auth/google/callback`, `POST /auth/google/disconnect`

## Tests & Eval

- `npx.cmd tsc --noEmit` — TypeScript check
- `npm.cmd test` — Vitest unit & route tests (mocked Ollama/external APIs)
- `npm.cmd run eval` — Behavioral eval (Fast Router, Safety Gate, and live Ollama tool/card check)
