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
| `MODEL` | `qwen3.5:9b` | Local model with native tool calling. |
| `PORT` / `BIND` | `8787` / `127.0.0.1` | Single-port server bind address and port. |
| `DEVICE_TOKEN` | auto on loopback | Required when `BIND` is not `127.0.0.1`. |
| `CORS_ORIGIN` | `http(s)://<bind>:<port>` | Explicit allowed PWA origin. |
| `PUBLIC_HOST` | none | Additional allowed `Host` header hostname (e.g. LAN/Tailscale host). |
| `TLS_CERT` / `TLS_KEY` | none | Optional PEM paths to enable HTTPS on the same port. |
| `DB_PATH` | `muse.db` | SQLite database file. |
| `GOOGLE_CREDENTIALS_PATH` | `./credentials.json` | Optional Google OAuth2 client credentials JSON. |
| `GOOGLE_TOKEN_PATH` | `./token.json` | Optional Google OAuth2 token JSON. |
| `NTFY_URL` / `NTFY_TOPIC` | `https://ntfy.sh` / none | Optional ntfy server & topic for push notifications. |
| `MORNING_BRIEFING` | off | Set to `1` for a briefing in a new chat at 08:00. It loads the model. |
| `WEATHER_LAT` / `WEATHER_LON` | none | Your place, for weather in the briefing. |
| `PROACTIVE_ENABLED` | `1` | Set to `0` to turn off reminders, calendar notices and the briefing. |
| `SETTINGS_PATH` | `settings.json` | Safety choices, mode and model picked in the app. |
| `TELEGRAM_BOT_TOKEN` | none | Optional Telegram bot token for long-polling. |
| `TELEGRAM_ALLOWED_CHAT_ID` | none | Strict single-user Telegram chat ID allowlist. |

Needs Node 22.5+ (built-in `node:sqlite`).

## API Endpoints

- **Core & Health:** `GET /health`, `POST /chat` (SSE), `POST /chat/stop`, `GET /models`, `POST /model`, `GET /threads`, `GET /threads/:id`, `DELETE /threads/:id`
- **Approvals:** `GET /approvals`, `POST /approvals/:id` (SSE)
- **Tasks, Notes, Reminders, Memory:** `GET/POST/PATCH/DELETE /workspace/tasks`, `GET/POST/PATCH/DELETE /notes`, `GET/POST/DELETE /reminders`, `GET/DELETE /memory`
- **PC Control & Audit:** `GET /pc/status`, `POST /pc/safety`, `POST /pc/kill`, `POST /pc/reset`, `POST /pc/cancel`, `POST /pc/speak`
- **Google OAuth:** `POST /auth/google/credentials`, `POST /auth/google/start-session`, `GET /auth/google/start`, `GET /auth/google/callback`, `POST /auth/google/disconnect`

## Tests & Eval

- `npx.cmd tsc --noEmit` — TypeScript check
- `npm.cmd test` — Vitest unit & route tests (mocked Ollama/external APIs)
- `npm.cmd run eval` — Behavioral eval (Fast Router, Safety Gate, and live Ollama tool/card check)
