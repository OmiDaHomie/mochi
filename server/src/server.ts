import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { HttpError, runChat, systemPrompt, type AgentEvent } from './agent.ts';
import {
  buildGoogleAuthUrl,
  disconnectCalendar,
  exchangeGoogleCode,
  hasCalendarCredentials,
  isCalendarConfigured,
  saveCalendarCredentials,
} from './calendar.ts';
import type { Config } from './config.ts';
import { getMessages } from './db.ts';
import { saveUploadedDocument } from './documents.ts';
import { createGoal, deleteGoal, listGoals, updateGoalStep } from './goals.ts';
import { isNtfyConfigured } from './notifier.ts';
import { ollamaStatus } from './ollama.ts';
import {
  listProactiveFeed,
  runConflictWatcher,
  runMorningBriefing,
  type ProactiveDeps,
} from './proactive.ts';
import { createReminder, deleteReminder, listReminders } from './reminders.ts';
import { deleteRoutine, findRoutine, listRoutines, matchRoutineTrigger, runSavedRoutine } from './routines.ts';
import {
  createNote,
  createWorkspaceTask,
  deleteNote,
  deleteWorkspaceTask,
  listNotes,
  listWorkspaceTasks,
  promoteNoteToTask,
  updateNote,
  updateWorkspaceTask,
  type NoteKind,
  type TaskPriority,
} from './workspaceItems.ts';
import { estimatePromptTokens } from './memoryFiles.ts';
import { cancelTask, listTasks, resumeApprovalAndSyncTask, startBackgroundTask } from './tasks.ts';
import { findTool } from './tools.ts';
import { emitOverlay, getLiveConfig, getLiveMode, setLiveMode, subscribeOverlay, updateLiveConfig } from './pc/overlayBus.ts';
import { getLiveRuntime, type InteractionMode, type ProactivityLevel } from './live/index.ts';
import { executePcAction, routeFastCommand } from './pc/router.ts';
import {
  APPROVAL_REQUIRED_TOOLS,
  defaultAppPermissions,
  defaultSafetyConfig,
  isKillSwitchActive,
  isScreenLocked,
  resetKillSwitch,
  setScreenLocked,
  triggerKillSwitch,
  type PcToolName,
} from './pc/safety.ts';
import { createPlatformAdapter } from './pc/windows.ts';

const MAX_BODY = 25 * 1024 * 1024; // base64 photos

interface VoiceListenResult {
  ok: boolean;
  text?: string;
  error?: string;
}

let voiceWorker: ChildProcess | null = null;
let voiceWorkerReady = false;
let voiceStdoutBuf = '';
let voicePending: {
  resolve: (r: VoiceListenResult) => void;
  timer: ReturnType<typeof setTimeout>;
} | null = null;
let voiceReadyWaiters: Array<() => void> = [];
let voiceRecordingWaiters: Array<() => void> = [];
let voiceRecording = false;

function killVoiceWorker() {
  if (voiceWorker) {
    try {
      voiceWorker.kill();
    } catch {}
    voiceWorker = null;
  }
  voiceWorkerReady = false;
  voiceStdoutBuf = '';
  if (voicePending) {
    clearTimeout(voicePending.timer);
    voicePending.resolve({ ok: false, error: 'Microphone capture cancelled.' });
    voicePending = null;
  }
}

process.on('exit', killVoiceWorker);

export function warmVoiceWorker(): boolean {
  if (voiceWorker && !voiceWorker.killed) return true;
  const voiceDir = resolve(import.meta.dirname, '..', '..', 'voice');
  const scriptPath = resolve(voiceDir, 'transcribe_once.py');
  if (!existsSync(scriptPath)) return false;

  const pythonExe = process.env.PYTHON || 'python';
  voiceWorkerReady = false;
  voiceStdoutBuf = '';
  const child = spawn(pythonExe, [scriptPath, '--worker'], {
    cwd: resolve(voiceDir, '..'),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  voiceWorker = child;

  child.stdout?.on('data', (chunk: Buffer) => {
    voiceStdoutBuf += chunk.toString('utf8');
    const lines = voiceStdoutBuf.split(/\r?\n/);
    voiceStdoutBuf = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line === 'MOCHI_READY') {
        voiceWorkerReady = true;
        const waiters = voiceReadyWaiters.splice(0);
        for (const w of waiters) w();
        console.log('[pc/listen] Warm Whisper worker ready.');
        continue;
      }
      if (line === 'MOCHI_RECORDING') {
        voiceRecording = true;
        const waiters = voiceRecordingWaiters.splice(0);
        for (const w of waiters) w();
        continue;
      }
      if (line.startsWith('MOCHI_JSON:') && voicePending) {
        const pending = voicePending;
        voicePending = null;
        clearTimeout(pending.timer);
        try {
          const parsed = JSON.parse(line.slice('MOCHI_JSON:'.length)) as VoiceListenResult;
          const out = { ok: Boolean(parsed.ok), text: parsed.text, error: parsed.error };
          console.log('[pc/listen] Result:', out);
          pending.resolve(out);
        } catch {
          pending.resolve({ ok: false, error: 'Invalid transcript payload.' });
        }
      }
    }
  });

  child.on('exit', () => {
    if (voiceWorker === child) {
      voiceWorker = null;
      voiceWorkerReady = false;
    }
    const waiters = voiceReadyWaiters.splice(0);
    for (const w of waiters) w();
    if (voicePending) {
      const pending = voicePending;
      voicePending = null;
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: 'Voice worker exited unexpectedly.' });
    }
  });
  return true;
}

async function ensureVoiceWorkerReady(): Promise<boolean> {
  if (!warmVoiceWorker() || !voiceWorker?.stdin) return false;
  if (!voiceWorkerReady) {
    await new Promise<void>((r) => {
      const t = setTimeout(r, 15_000);
      voiceReadyWaiters.push(() => {
        clearTimeout(t);
        r();
      });
    });
  }
  return Boolean(voiceWorker && voiceWorker.stdin && voiceWorkerReady);
}

async function startManualVoiceRecording(): Promise<{ ok: boolean; recording?: boolean; error?: string }> {
  if (!(await ensureVoiceWorkerReady())) {
    return { ok: false, error: 'Voice worker failed to initialize.' };
  }
  const waitRec = new Promise<void>((r) => {
    const t = setTimeout(r, 3000);
    voiceRecordingWaiters.push(() => {
      clearTimeout(t);
      r();
    });
  });
  voiceWorker!.stdin!.write('start\n');
  await waitRec;
  return { ok: true, recording: true };
}

async function stopManualVoiceRecording(): Promise<VoiceListenResult> {
  if (!voiceWorker || !voiceWorker.stdin || !voiceWorkerReady) {
    voiceRecording = false;
    return { ok: false, error: 'Voice worker not running.' };
  }
  voiceRecording = false;
  if (voicePending) {
    return { ok: false, error: 'Already transcribing.' };
  }
  return new Promise<VoiceListenResult>((resolvePromise) => {
    const timer = setTimeout(() => {
      if (voicePending) {
        voicePending = null;
        killVoiceWorker();
        resolvePromise({ ok: false, error: 'Transcription timed out.' });
      }
    }, 25_000);
    voicePending = { resolve: resolvePromise, timer };
    voiceWorker!.stdin!.write('stop\n');
  });
}

async function listenWithWarmWorker(res: ServerResponse): Promise<VoiceListenResult> {
  if (!warmVoiceWorker() || !voiceWorker?.stdin) {
    return { ok: false, error: 'Local voice script not found.' };
  }
  if (!voiceWorkerReady) {
    await new Promise<void>((r) => {
      const t = setTimeout(r, 15_000);
      voiceReadyWaiters.push(() => {
        clearTimeout(t);
        r();
      });
    });
  }
  if (!voiceWorker || !voiceWorker.stdin || !voiceWorkerReady) {
    return { ok: false, error: 'Voice worker failed to initialize.' };
  }
  if (voicePending) {
    return { ok: false, error: 'Already listening.' };
  }

  return new Promise<VoiceListenResult>((resolvePromise) => {
    const timer = setTimeout(() => {
      if (voicePending) {
        voicePending = null;
        killVoiceWorker();
        resolvePromise({ ok: false, error: 'Microphone capture timed out.' });
      }
    }, 25_000);

    voicePending = { resolve: resolvePromise, timer };
    res.on('close', () => {
      if (!res.writableEnded && voicePending) {
        killVoiceWorker();
      }
    });
    voiceWorker!.stdin!.write('listen\n');
  });
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
};

function isStaticPath(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/sw.js' ||
    pathname.startsWith('/assets/') ||
    /^\/(?:workbox-[^/]+\.js|icon-[^/]+\.svg|mochi-[a-z0-9-]+\.(?:jpg|gif)|favicon\.ico)$/.test(pathname)
  );
}

function tryServeStatic(pathname: string, res: ServerResponse, staticDir?: string): boolean {
  if (!staticDir || !isStaticPath(pathname)) return false;
  const root = resolve(staticDir);
  if (!existsSync(root)) return false;
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const full = resolve(root, rel);
  if (!full.startsWith(root)) return false;
  if (!existsSync(full) || !statSync(full).isFile()) return false;
  const mime = MIME_TYPES[extname(full).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff' });
  res.end(readFileSync(full));
  return true;
}

function extractHostname(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end >= 0 ? trimmed.slice(1, end) : trimmed;
  }
  const colon = trimmed.indexOf(':');
  return colon >= 0 ? trimmed.slice(0, colon) : trimmed;
}

function isAllowedHost(req: IncomingMessage, allowedHosts: Set<string>): boolean {
  const host = req.headers.host;
  if (!host) return true;
  return allowedHosts.has(extractHostname(host));
}

function isAllowedOrigin(req: IncomingMessage, corsOrigin: string): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (corsOrigin === '*') return true;
  if (origin === corsOrigin) return true;
  const host = req.headers.host;
  if (host && (origin === `http://${host}` || origin === `https://${host}`)) return true;
  return false;
}

export type AppConfig = Pick<Config, 'deviceToken' | 'corsOrigin' | 'ollamaUrl' | 'model'> & {
  staticDir?: string;
  bind?: string;
  publicHost?: string;
  tlsCert?: string;
  tlsKey?: string;
};

export type VoiceIntent = 'command' | 'ignore' | 'approve' | 'deny';

const VOICE_APPROVE_RE =
  /^(?:(?:yes|yeah|yep|sure|ok|okay)(?:[,\s]+(?:go ahead|do it|allow|approve|please))?|allow|approve|go ahead|do it)$/i;
const VOICE_DENY_RE =
  /^(?:(?:no|nope)(?:[,\s]+(?:thanks|thank you|skip|not now|cancel))?|deny|skip|not now|don't|cancel)$/i;
const VOICE_ACTION_LEAD_RE =
  /^(?:open|launch|start|run|close|quit|focus|switch|search|google|look up|find|check|inspect|click|press|type|write|scroll|read|summarize|explain|tell me|show me|where|what|how|why|who|when|set|create|add|remove|delete|remind|remember|forget|save|take|mute|unmute|play|pause|next|previous|volume|stop|cancel|wait|clear)\b/i;
const VOICE_CHATTER_RE = /^(?:no,\s*i\b|wait,\s*i\b|hold on|hang on|sorry|bro\b|dude\b|man\b)/i;

export function classifyVoiceIntent(
  rawTranscript: string,
  opts: {
    alwaysOn?: boolean;
    inFollowUpWindow?: boolean;
    hasPendingApproval?: boolean;
    hasRoutineMatch?: boolean;
  } = {},
): VoiceIntent {
  const trimmed = rawTranscript.trim();
  const stripped = trimmed.replace(/[.?!,]+$/, '').trim();
  if (!stripped) return 'ignore';

  if (opts.hasPendingApproval) {
    if (VOICE_APPROVE_RE.test(stripped)) return 'approve';
    if (VOICE_DENY_RE.test(stripped)) return 'deny';
  }

  if (!opts.alwaysOn) return 'command';
  if (/\b(?:mochi|puiu)\b/i.test(trimmed)) return 'command';
  if (opts.hasRoutineMatch || routeFastCommand(trimmed) !== null) return 'command';

  const withoutLead = stripped
    .replace(/^(?:(?:hey|ok|okay)\s+)?(?:(?:please|can you|could you)\s+)*/i, '')
    .trim();
  if (VOICE_ACTION_LEAD_RE.test(withoutLead)) return 'command';

  if (opts.inFollowUpWindow && !VOICE_CHATTER_RE.test(trimmed)) {
    return 'command';
  }
  return 'ignore';
}

export function createApp(deps: ProactiveDeps, config: AppConfig): Server {
  let lastVoiceInteractionAt = 0;
  const allowedHosts = new Set(
    ['127.0.0.1', 'localhost', config.bind, config.publicHost]
      .filter((h): h is string => Boolean(h))
      .map((h) => h.toLowerCase()),
  );
  const startNonces = new Map<string, number>();
  const oauthStates = new Map<string, number>();
  const scheme = config.tlsCert && config.tlsKey ? 'https' : 'http';

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    if (!isAllowedHost(req, allowedHosts)) {
      return json(res, 403, { error: 'host not allowed' });
    }

    const parsedUrl = new URL(req.url ?? '/', 'http://x');

    // Serve built PWA static assets on the same port (eliminates CORS & vite preview)
    if (req.method === 'GET' && tryServeStatic(parsedUrl.pathname, res, config.staticDir)) {
      return;
    }

    if (!isAllowedOrigin(req, config.corsOrigin)) {
      return json(res, 403, { error: 'origin not allowed' });
    }

    const allowOrigin = req.headers.origin && isAllowedOrigin(req, config.corsOrigin)
      ? req.headers.origin
      : config.corsOrigin;
    res.setHeader('Access-Control-Allow-Origin', allowOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();

    const isGoogleCallback = req.method === 'GET' && parsedUrl.pathname === '/auth/google/callback';
    const isGoogleStart = req.method === 'GET' && parsedUrl.pathname === '/auth/google/start';
    if (!isGoogleCallback && !isGoogleStart) {
      if (!authorized(req, config.deviceToken)) return json(res, 401, { error: 'unauthorized' });
    }

    try {
      await route(req, res, deps, {
        ...config,
        scheme,
        startNonces,
        oauthStates,
        getLastVoiceAt: () => lastVoiceInteractionAt,
        touchVoiceAt: () => {
          lastVoiceInteractionAt = Date.now();
        },
      });
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (res.headersSent) {
        if (!res.writableEnded && !res.destroyed) {
          sse(res, { event: 'error', data: { message: (e as Error).message } });
          res.end();
        }
      } else {
        json(res, status, { error: (e as Error).message });
      }
    }
  };

  if (config.tlsCert && config.tlsKey) {
    return createHttpsServer(
      { cert: readFileSync(config.tlsCert), key: readFileSync(config.tlsKey) },
      handler,
    ) as unknown as Server;
  }
  return createServer(handler);
}

interface RouteCtx {
  ollamaUrl: string;
  model: string;
  bind?: string;
  scheme: 'http' | 'https';
  startNonces: Map<string, number>;
  oauthStates: Map<string, number>;
  getLastVoiceAt: () => number;
  touchVoiceAt: () => void;
}

function consumeNonce(map: Map<string, number>, value: string | null): boolean {
  if (!value) return false;
  const exp = map.get(value);
  map.delete(value);
  return typeof exp === 'number' && Date.now() <= exp;
}

async function route(req: IncomingMessage, res: ServerResponse, deps: ProactiveDeps, config: RouteCtx) {
  const { pathname } = new URL(req.url ?? '/', 'http://x');
  const parts = pathname.split('/').filter(Boolean);
  const { db } = deps;

  if (req.method === 'POST' && pathname === '/pc/kill') {
    triggerKillSwitch();
    emitOverlay({ kind: 'clear' });
    return json(res, 200, { ok: true, killed: true });
  }
  if (req.method === 'POST' && pathname === '/pc/reset') {
    resetKillSwitch();
    return json(res, 200, { ok: true, killed: false });
  }
  if (req.method === 'POST' && pathname === '/pc/cancel') {
    emitOverlay({ kind: 'clear' });
    resetKillSwitch();
    return json(res, 200, { ok: true, cancelled: true });
  }
  if (req.method === 'GET' && pathname === '/pc/status') {
    const cfg = (deps.safetyConfig ??= defaultSafetyConfig());
    const logFile = deps.auditLogPath ?? join(process.cwd(), 'logs', 'actions.log');
    const recentActions = existsSync(logFile)
      ? readFileSync(logFile, 'utf8')
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(-5)
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return { raw: line };
            }
          })
      : [];
    return json(res, 200, {
      os: process.platform === 'win32' ? 'windows' : process.platform,
      killSwitchActive: isKillSwitchActive(),
      allowlist: cfg.allowlist,
      blockedApps: cfg.blockedApps,
      trustedTools: cfg.trustedTools,
      turboMode: Boolean(cfg.turboMode),
      promptTokenEstimate: estimatePromptTokens(systemPrompt(db)),
      recentActions,
    });
  }
  if (req.method === 'POST' && pathname === '/pc/safety') {
    const body = await readJson(req);
    const cfg = (deps.safetyConfig ??= defaultSafetyConfig());
    if (Array.isArray(body.trustedTools)) {
      cfg.trustedTools = body.trustedTools.filter(
        (t): t is PcToolName => typeof t === 'string' && APPROVAL_REQUIRED_TOOLS.has(t as PcToolName),
      );
    }
    if (Array.isArray(body.allowlist)) {
      cfg.allowlist = body.allowlist
        .filter((a): a is string => typeof a === 'string')
        .map((a) => a.trim().toLowerCase())
        .filter(Boolean);
    }
    if (typeof body.turboMode === 'boolean') {
      cfg.turboMode = body.turboMode;
    }
    return json(res, 200, {
      ok: true,
      allowlist: cfg.allowlist,
      blockedApps: cfg.blockedApps,
      trustedTools: cfg.trustedTools,
      turboMode: Boolean(cfg.turboMode),
    });
  }
  if (req.method === 'POST' && pathname === '/pc/speak') {
    const body = await readJson(req);
    if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'text is required');
    const text = body.text.trim().slice(0, 1000);
    const live = getLiveRuntime();
    if (live.activeTtsCancel) {
      live.activeTtsCancel();
      live.activeTtsCancel = null;
    }
    if (process.platform === 'win32') {
      const child = execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak($env:MOCHI_SPEAK_TEXT)',
        ],
        { env: { ...process.env, MOCHI_SPEAK_TEXT: text }, timeout: 15000, windowsHide: true },
        () => {
          if (live.activeTtsCancel === cancelFn) live.activeTtsCancel = null;
        },
      );
      const cancelFn = () => {
        try {
          child.kill();
        } catch {}
      };
      live.activeTtsCancel = cancelFn;
      live.lastSpokenReplyAt = Date.now();
    }
    return json(res, 200, { ok: true, spoken: process.platform === 'win32' });
  }
  if (req.method === 'POST' && pathname === '/pc/speak/stop') {
    const live = getLiveRuntime();
    const hadActive = Boolean(live.activeTtsCancel);
    if (live.activeTtsCancel) {
      live.activeTtsCancel();
      live.activeTtsCancel = null;
    }
    return json(res, 200, { ok: true, interrupted: hadActive });
  }
  if (req.method === 'POST' && pathname === '/pc/listen') {
    console.log('[pc/listen] Starting local mic capture (warm worker)...');
    const result = await listenWithWarmWorker(res);
    return json(res, 200, result);
  }
  if (req.method === 'POST' && pathname === '/pc/voice/start') {
    const started = await startManualVoiceRecording();
    return json(res, started.ok ? 200 : 500, started);
  }
  if (req.method === 'POST' && pathname === '/pc/voice/stop') {
    const body = await readJson(req).catch(() => ({} as Record<string, unknown>));
    const listenRes = await stopManualVoiceRecording();
    if (!listenRes.ok || !listenRes.text?.trim()) {
      return json(res, 200, { ok: false, error: listenRes.error || 'No speech detected.' });
    }
    const text = listenRes.text.trim();
    config.touchVoiceAt();
    if (body.hasPendingApproval) {
      const intent = classifyVoiceIntent(text, { alwaysOn: false, hasPendingApproval: true });
      if (intent === 'approve' || intent === 'deny') {
        return json(res, 200, { ok: true, mode: 'approval', approve: intent === 'approve', text });
      }
    }
    const matchedRoutine = matchRoutineTrigger(deps.db, text);
    if (matchedRoutine) {
      const safetyConfig = (deps.safetyConfig ??= defaultSafetyConfig());
      const rRes = await runSavedRoutine({
        routine: matchedRoutine,
        source: 'voice',
        adapter: deps.pcAdapter,
        config: safetyConfig,
        logPath: deps.auditLogPath,
      });
      if (rRes.status !== 'require_approval') {
        return json(res, 200, {
          ok: rRes.ok,
          mode: 'router',
          status: rRes.status,
          message: rRes.message,
          text,
          durationMs: rRes.durationMs,
        });
      }
    }
    const routed = routeFastCommand(text);
    if (routed) {
      const safetyConfig = (deps.safetyConfig ??= defaultSafetyConfig());
      const execRes = await executePcAction({
        tool: routed.tool,
        args: routed.args,
        source: 'voice',
        path: 'router',
        adapter: deps.pcAdapter ?? createPlatformAdapter(),
        config: safetyConfig,
        logPath: deps.auditLogPath,
      });
      if (execRes.status !== 'require_approval') {
        return json(res, 200, {
          ok: true,
          mode: 'router',
          status: execRes.status,
          message: execRes.message,
          text,
          durationMs: execRes.durationMs,
        });
      }
    }
    return json(res, 200, { ok: true, mode: 'chat', text });
  }
  if (req.method === 'POST' && pathname === '/pc/voice-command') {
    const body = await readJson(req).catch(() => ({} as Record<string, unknown>));
    console.log('[pc/voice-command] Starting local mic capture...');
    const listenRes = await listenWithWarmWorker(res);
    if (!listenRes.ok || !listenRes.text?.trim()) {
      return json(res, 200, { ok: false, error: listenRes.error || 'No speech detected.' });
    }
    const text = listenRes.text.trim();
    const matchedRoutine = matchRoutineTrigger(deps.db, text);
    const inFollowUpWindow = config.getLastVoiceAt() > 0 && Date.now() - config.getLastVoiceAt() <= 18_000;
    const intent = classifyVoiceIntent(text, {
      alwaysOn: Boolean(body.alwaysOn),
      hasPendingApproval: Boolean(body.hasPendingApproval),
      inFollowUpWindow,
      hasRoutineMatch: Boolean(matchedRoutine),
    });
    if (intent === 'ignore') {
      console.log('[pc/voice-command] Ignored side chatter:', text);
      return json(res, 200, { ok: true, mode: 'ignored', text });
    }
    config.touchVoiceAt();
    if (intent === 'approve' || intent === 'deny') {
      return json(res, 200, { ok: true, mode: 'approval', approve: intent === 'approve', text });
    }
    if (matchedRoutine) {
      const safetyConfig = (deps.safetyConfig ??= defaultSafetyConfig());
      const rRes = await runSavedRoutine({
        routine: matchedRoutine,
        source: 'voice',
        adapter: deps.pcAdapter,
        config: safetyConfig,
        logPath: deps.auditLogPath,
      });
      if (rRes.status !== 'require_approval') {
        return json(res, 200, {
          ok: rRes.ok,
          mode: 'router',
          status: rRes.status,
          message: rRes.message,
          durationMs: rRes.durationMs,
        });
      }
    }
    const routed = routeFastCommand(text);
    if (routed) {
      const safetyConfig = (deps.safetyConfig ??= defaultSafetyConfig());
      const execRes = await executePcAction({
        tool: routed.tool,
        args: routed.args,
        source: 'voice',
        path: 'router',
        adapter: deps.pcAdapter ?? createPlatformAdapter(),
        config: safetyConfig,
        logPath: deps.auditLogPath,
      });
      if (execRes.status !== 'require_approval') {
        return json(res, 200, {
          ok: true,
          mode: 'router',
          status: execRes.status,
          message: execRes.message,
          durationMs: execRes.durationMs,
        });
      }
    }
    return json(res, 200, { ok: true, mode: 'chat', text });
  }
  if (req.method === 'GET' && pathname === '/pc/overlay/stream') {
    subscribeOverlay(res);
    return;
  }
  if (req.method === 'POST' && pathname === '/pc/live/toggle') {
    const body = await readJson(req);
    const next = typeof body.active === 'boolean' ? body.active : !getLiveMode();
    if (next && isKillSwitchActive()) {
      resetKillSwitch();
    }
    const active = setLiveMode(next);
    const live = getLiveRuntime();
    live.awareness.setActive(active);
    if (!active) {
      live.controller.handleInstantCommand('stop');
      emitOverlay({ kind: 'clear' });
    }
    emitOverlay({ kind: 'live_mode', active });
    return json(res, 200, { ok: true, active });
  }
  if (req.method === 'POST' && pathname === '/pc/overlay/clear') {
    emitOverlay({ kind: 'clear' });
    return json(res, 200, { ok: true });
  }
  if (req.method === 'GET' && pathname === '/pc/live/config') {
    return json(res, 200, { ...getLiveConfig(), active: getLiveMode() });
  }
  if (req.method === 'POST' && pathname === '/pc/live/config') {
    const body = await readJson(req);
    const patch: Partial<ReturnType<typeof getLiveConfig>> = {};
    if (typeof body.displayIndex === 'number' && Number.isFinite(body.displayIndex) && body.displayIndex >= 0) {
      patch.displayIndex = Math.floor(body.displayIndex);
    }
    if (
      body.displayBounds &&
      typeof body.displayBounds === 'object' &&
      !Array.isArray(body.displayBounds)
    ) {
      const b = body.displayBounds as Record<string, unknown>;
      if (
        typeof b.x === 'number' &&
        typeof b.y === 'number' &&
        typeof b.width === 'number' &&
        typeof b.height === 'number'
      ) {
        patch.displayBounds = { x: b.x, y: b.y, width: b.width, height: b.height };
      }
    }
    if (
      body.controlMode === 'observe' ||
      body.controlMode === 'guide' ||
      body.controlMode === 'assist' ||
      body.controlMode === 'act'
    ) {
      patch.controlMode = body.controlMode as InteractionMode;
    }
    const updated = updateLiveConfig(patch);
    emitOverlay({ kind: 'config', ...updated });
    return json(res, 200, { ok: true, ...updated });
  }
  if (req.method === 'GET' && pathname === '/pc/live/state') {
    const live = getLiveRuntime();
    return json(res, 200, {
      ok: true,
      active: getLiveMode(),
      locked: isScreenLocked(),
      suspended: live.awareness.isSuspended(),
      suspendedReason: live.awareness.getSuspendedReason(),
      config: getLiveConfig(),
      controllerState: live.controller.getState(),
      steeringQueue: live.controller.peekSteering(),
      proactivityLevel: live.proactivityLevel,
      handsFreeVoice: live.handsFreeVoice,
      workingMemory: live.memory.get(),
      undoStack: live.undo.list(),
      demoRecording: live.recorder.isRecording(),
      demoStepCount: live.recorder.getSteps().length,
    });
  }
  if (req.method === 'POST' && pathname === '/pc/live/lock') {
    const body = await readJson(req);
    const locked = Boolean(body.locked);
    setScreenLocked(locked);
    const live = getLiveRuntime();
    live.awareness.setLocked(locked);
    if (locked) {
      live.controller.handleInstantCommand('stop');
      if (live.activeTtsCancel) {
        live.activeTtsCancel();
        live.activeTtsCancel = null;
      }
      if (voiceRecording) {
        await stopManualVoiceRecording().catch(() => {});
      }
      emitOverlay({ kind: 'suspended', suspended: true, reason: 'Screen is locked.' });
      emitOverlay({ kind: 'clear' });
    } else {
      emitOverlay({ kind: 'suspended', suspended: false });
    }
    return json(res, 200, { ok: true, locked });
  }
  if (req.method === 'POST' && pathname === '/pc/live/command') {
    const body = await readJson(req);
    const text = typeof body.text === 'string' ? body.text : '';
    const live = getLiveRuntime();
    const resCmd = live.controller.handleInstantCommand(text);
    if (resCmd.command === 'stop' || resCmd.command === 'surrender') {
      if (live.activeTtsCancel) {
        live.activeTtsCancel();
        live.activeTtsCancel = null;
      }
      emitOverlay({ kind: 'clear' });
    }
    if (resCmd.command === 'forget_that') {
      live.memory.forgetLast();
    }
    return json(res, 200, { ok: true, ...resCmd });
  }
  if (req.method === 'POST' && pathname === '/pc/live/steer') {
    const body = await readJson(req);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) throw new HttpError(400, 'text is required');
    const live = getLiveRuntime();
    live.controller.pushSteering(text);
    live.memory.addConstraint(text);
    return json(res, 200, { ok: true, queue: live.controller.peekSteering() });
  }
  if (req.method === 'POST' && pathname === '/pc/live/undo') {
    const live = getLiveRuntime();
    const result = await live.undo.undoLast();
    return json(res, 200, result);
  }
  if (req.method === 'POST' && pathname === '/pc/live/proactivity') {
    const body = await readJson(req);
    const level = body.level as ProactivityLevel;
    if (!['off', 'on_ask', 'suggestions', 'active'].includes(level)) {
      throw new HttpError(400, 'invalid proactivity level');
    }
    const live = getLiveRuntime();
    live.proactivityLevel = level;
    return json(res, 200, { ok: true, proactivityLevel: level });
  }
  if (req.method === 'GET' && pathname === '/pc/live/permissions') {
    const cfg = (deps.safetyConfig ??= defaultSafetyConfig());
    return json(res, 200, {
      ok: true,
      appPermissions: cfg.appPermissions ?? defaultAppPermissions(),
      blockedApps: cfg.blockedApps,
    });
  }
  if (req.method === 'POST' && pathname === '/pc/live/permissions') {
    const body = await readJson(req);
    const cfg = (deps.safetyConfig ??= defaultSafetyConfig());
    const matrix = (cfg.appPermissions ??= defaultAppPermissions());
    const app = typeof body.app === 'string' ? body.app.trim().toLowerCase() : '';
    if (!app) throw new HttpError(400, 'app is required');
    const valid = (v: unknown): v is 'allow' | 'ask' | 'blocked' => v === 'allow' || v === 'ask' || v === 'blocked';
    const current = matrix[app] ?? { observe: 'ask', guide: 'ask', control: 'ask' };
    matrix[app] = {
      observe: valid(body.observe) ? body.observe : current.observe,
      guide: valid(body.guide) ? body.guide : current.guide,
      control: valid(body.control) ? body.control : current.control,
    };
    return json(res, 200, { ok: true, app, permission: matrix[app] });
  }
  if (req.method === 'POST' && pathname === '/pc/live/demo/start') {
    const body = await readJson(req).catch(() => ({} as Record<string, unknown>));
    const name = typeof body.name === 'string' ? body.name : '';
    return json(res, 200, getLiveRuntime().recorder.start(name));
  }
  if (req.method === 'POST' && pathname === '/pc/live/demo/record') {
    const body = await readJson(req);
    const tool = body.tool as PcToolName;
    const args = body.args && typeof body.args === 'object' ? (body.args as Record<string, unknown>) : {};
    return json(res, 200, getLiveRuntime().recorder.recordSemanticStep(tool, args));
  }
  if (req.method === 'POST' && pathname === '/pc/live/demo/stop') {
    return json(res, 200, getLiveRuntime().recorder.stop());
  }
  if (req.method === 'POST' && pathname === '/pc/live/demo/save') {
    const body = await readJson(req).catch(() => ({} as Record<string, unknown>));
    const name = typeof body.name === 'string' ? body.name : undefined;
    const saved = getLiveRuntime().recorder.saveToDb(db, name);
    return json(res, 200, { ok: true, routine: saved });
  }
  // Saved Routines CRUD & replay
  if (req.method === 'GET' && pathname === '/routines') {
    return json(res, 200, { ok: true, routines: listRoutines(db) });
  }
  if (req.method === 'DELETE' && parts[0] === 'routines' && parts.length === 2) {
    const name = decodeURIComponent(parts[1]);
    return json(res, 200, { ok: true, ...deleteRoutine(db, name) });
  }
  if (req.method === 'POST' && parts[0] === 'routines' && parts[2] === 'run' && parts.length === 3) {
    const name = decodeURIComponent(parts[1]);
    const routine = findRoutine(db, name);
    if (!routine) throw new HttpError(404, 'routine not found');
    const result = await runSavedRoutine({
      routine,
      source: 'text',
      adapter: deps.pcAdapter,
      config: deps.safetyConfig ?? defaultSafetyConfig(),
      logPath: deps.auditLogPath,
    });
    return json(res, 200, result);
  }
  // Notes & Ideas CRUD
  if (req.method === 'GET' && pathname === '/notes') {
    const q = new URL(req.url ?? '/', 'http://x').searchParams.get('kind');
    const kind: NoteKind | undefined = q === 'note' || q === 'idea' ? q : undefined;
    return json(res, 200, { ok: true, notes: listNotes(db, kind) });
  }
  if (req.method === 'POST' && pathname === '/notes') {
    const body = await readJson(req);
    const title = typeof body.title === 'string' ? body.title : '';
    if (!title.trim()) throw new HttpError(400, 'title is required');
    const note = createNote(db, {
      kind: body.kind === 'idea' ? 'idea' : 'note',
      title,
      body: typeof body.body === 'string' ? body.body : '',
      tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
      pinned: Boolean(body.pinned),
    });
    return json(res, 201, { ok: true, note });
  }
  if (req.method === 'PATCH' && parts[0] === 'notes' && parts.length === 2) {
    const body = await readJson(req);
    const updated = updateNote(db, decodeURIComponent(parts[1]), {
      ...(body.kind === 'idea' || body.kind === 'note' ? { kind: body.kind as NoteKind } : {}),
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.body === 'string' ? { body: body.body } : {}),
      ...(Array.isArray(body.tags) ? { tags: body.tags.map(String) } : {}),
      ...(typeof body.pinned === 'boolean' ? { pinned: body.pinned } : {}),
    });
    if (!updated) throw new HttpError(404, 'note not found');
    return json(res, 200, { ok: true, note: updated });
  }
  if (req.method === 'DELETE' && parts[0] === 'notes' && parts.length === 2) {
    const deleted = deleteNote(db, decodeURIComponent(parts[1]));
    if (!deleted) throw new HttpError(404, 'note not found');
    return json(res, 200, { ok: true, deleted: true });
  }
  if (req.method === 'POST' && parts[0] === 'notes' && parts[2] === 'promote' && parts.length === 3) {
    const task = promoteNoteToTask(db, decodeURIComponent(parts[1]));
    if (!task) throw new HttpError(404, 'note not found');
    return json(res, 201, { ok: true, task });
  }
  // Workspace Tasks CRUD
  if (req.method === 'GET' && pathname === '/workspace/tasks') {
    return json(res, 200, { ok: true, tasks: listWorkspaceTasks(db) });
  }
  if (req.method === 'POST' && pathname === '/workspace/tasks') {
    const body = await readJson(req);
    const title = typeof body.title === 'string' ? body.title : '';
    if (!title.trim()) throw new HttpError(400, 'title is required');
    const priority: TaskPriority =
      body.priority === 'high' || body.priority === 'low' ? body.priority : 'med';
    const task = createWorkspaceTask(db, {
      title,
      priority,
      dueDate: typeof body.dueDate === 'string' ? body.dueDate : null,
      done: Boolean(body.done),
    });
    return json(res, 201, { ok: true, task });
  }
  if (req.method === 'PATCH' && parts[0] === 'workspace' && parts[1] === 'tasks' && parts.length === 3) {
    const body = await readJson(req);
    const updated = updateWorkspaceTask(db, decodeURIComponent(parts[2]), {
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.done === 'boolean' ? { done: body.done } : {}),
      ...(body.priority === 'high' || body.priority === 'low' || body.priority === 'med'
        ? { priority: body.priority as TaskPriority }
        : {}),
      ...(body.dueDate !== undefined ? { dueDate: typeof body.dueDate === 'string' ? body.dueDate : null } : {}),
    });
    if (!updated) throw new HttpError(404, 'task not found');
    return json(res, 200, { ok: true, task: updated });
  }
  if (req.method === 'DELETE' && parts[0] === 'workspace' && parts[1] === 'tasks' && parts.length === 3) {
    const deleted = deleteWorkspaceTask(db, decodeURIComponent(parts[2]));
    if (!deleted) throw new HttpError(404, 'task not found');
    return json(res, 200, { ok: true, deleted: true });
  }
  if (req.method === 'GET' && pathname === '/health') {
    const ollama = await ollamaStatus(config.ollamaUrl, config.model);
    return json(res, 200, {
      ok: true,
      model: config.model,
      os: process.platform === 'win32' ? 'windows' : process.platform,
      killSwitchActive: isKillSwitchActive(),
      ollama,
      calendarConfigured: isCalendarConfigured(),
      calendarHasCredentials: hasCalendarCredentials(),
      ntfyConfigured: isNtfyConfigured(),
    });
  }
  if (req.method === 'POST' && pathname === '/auth/google/credentials') {
    const body = await readJson(req);
    if (typeof body.clientId !== 'string' || !body.clientId.trim()) throw new HttpError(400, 'clientId is required');
    if (typeof body.clientSecret !== 'string' || !body.clientSecret.trim()) throw new HttpError(400, 'clientSecret is required');
    saveCalendarCredentials(body.clientId, body.clientSecret);
    return json(res, 200, { ok: true, calendarHasCredentials: true });
  }
function pruneExpired(map: Map<string, number>, now = Date.now()) {
  for (const [k, exp] of map) {
    if (exp <= now) map.delete(k);
  }
}

  if (req.method === 'POST' && pathname === '/auth/google/start-session') {
    await readJson(req);
    pruneExpired(config.startNonces);
    const nonce = randomBytes(24).toString('hex');
    config.startNonces.set(nonce, Date.now() + 60_000);
    const hostHeader = req.headers.host || `${config.bind || '127.0.0.1'}:8787`;
    return json(res, 200, {
      ok: true,
      nonce,
      startUrl: `${config.scheme}://${hostHeader}/auth/google/start?nonce=${nonce}`,
    });
  }
  if (req.method === 'GET' && pathname === '/auth/google/start') {
    const fullUrl = new URL(req.url ?? '/', 'http://x');
    if (!consumeNonce(config.startNonces, fullUrl.searchParams.get('nonce'))) {
      return json(res, 401, { error: 'invalid or expired start nonce' });
    }
    pruneExpired(config.oauthStates);
    const state = randomBytes(24).toString('hex');
    config.oauthStates.set(state, Date.now() + 600_000);
    const hostHeader = req.headers.host || `${config.bind || '127.0.0.1'}:8787`;
    const redirectUri = `${config.scheme}://${hostHeader}/auth/google/callback`;
    const authUrl = buildGoogleAuthUrl(redirectUri, state);
    res.writeHead(302, { Location: authUrl });
    return void res.end();
  }
  if (req.method === 'GET' && pathname === '/auth/google/callback') {
    const hostHeader = req.headers.host || `${config.bind || '127.0.0.1'}:8787`;
    const fullUrl = new URL(req.url ?? '/', `${config.scheme}://${hostHeader}`);
    const code = fullUrl.searchParams.get('code');
    const state = fullUrl.searchParams.get('state');
    const err = fullUrl.searchParams.get('error');
    if (!consumeNonce(config.oauthStates, state)) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      return void res.end('<h2>Google Calendar sign-in failed</h2><p>Invalid or expired OAuth state.</p>');
    }
    res.writeHead(err || !code ? 400 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (err || !code) {
      return void res.end(`<h2>Google Calendar sign-in failed</h2><p>${err ?? 'Missing code'}</p>`);
    }
    const redirectUri = `${config.scheme}://${hostHeader}/auth/google/callback`;
    await exchangeGoogleCode(code, redirectUri);
    return void res.end(
      '<!doctype html><html><body style="font-family:system-ui;padding:40px;text-align:center;background:#F9F9FB;color:#1E293B"><h2>Google Calendar connected!</h2><p>You can close this tab and return to Mochi.</p></body></html>',
    );
  }
  if (req.method === 'POST' && pathname === '/auth/google/disconnect') {
    disconnectCalendar();
    return json(res, 200, { ok: true, calendarConfigured: false });
  }
  if (req.method === 'POST' && pathname === '/chat') {
    const body = await readJson(req);
    if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'text is required');
    const images = Array.isArray(body.images) ? body.images.filter((i): i is string => typeof i === 'string') : undefined;
    const threadId = typeof body.threadId === 'string' ? body.threadId : undefined;
    startSse(res);
    await runChat(deps, { threadId, text: body.text, images }, (e) => sse(res, e));
    return void res.end();
  }
  if (req.method === 'GET' && pathname === '/threads') {
    return json(res, 200, db.prepare('SELECT id, title, created_at, updated_at FROM threads ORDER BY updated_at DESC').all());
  }
  if (req.method === 'GET' && parts[0] === 'threads' && parts.length === 2) {
    const thread = db.prepare('SELECT id, title, created_at, updated_at FROM threads WHERE id = ?').get(parts[1]);
    if (!thread) throw new HttpError(404, 'thread not found');
    return json(res, 200, { ...thread, messages: getMessages(db, parts[1]) });
  }
  if (req.method === 'DELETE' && parts[0] === 'threads' && parts.length === 2) {
    const threadId = parts[1];
    const existing = db.prepare('SELECT 1 FROM threads WHERE id = ?').get(threadId);
    if (!existing) throw new HttpError(404, 'thread not found');
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM messages WHERE thread_id = ?').run(threadId);
      db.prepare('DELETE FROM approvals WHERE thread_id = ?').run(threadId);
      db.prepare('UPDATE tasks SET thread_id = NULL WHERE thread_id = ?').run(threadId);
      db.prepare('UPDATE artifacts SET thread_id = NULL WHERE thread_id = ?').run(threadId);
      db.prepare('DELETE FROM threads WHERE id = ?').run(threadId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return json(res, 200, { deleted: true, id: threadId });
  }
  if (req.method === 'GET' && pathname === '/approvals') {
    const rows = db.prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at").all() as Array<
      Record<string, unknown> & { args: string }
    >;
    return json(res, 200, rows.map((r) => ({ ...r, args: JSON.parse(r.args) })));
  }
  if (req.method === 'POST' && parts[0] === 'approvals' && parts.length === 2) {
    const body = await readJson(req);
    if (typeof body.approve !== 'boolean') throw new HttpError(400, 'approve must be a boolean');
    // Validate before opening the stream so 404/409 come back as plain JSON.
    const row = db.prepare('SELECT status FROM approvals WHERE id = ?').get(parts[1]) as { status: string } | undefined;
    if (!row) throw new HttpError(404, 'approval not found');
    if (row.status !== 'pending') throw new HttpError(409, `approval already ${row.status}`);
    startSse(res);
    await resumeApprovalAndSyncTask(deps, parts[1], body.approve, (e) => sse(res, e));
    return void res.end();
  }
  if (req.method === 'GET' && pathname === '/tasks') {
    return json(res, 200, listTasks(db));
  }
  if (req.method === 'POST' && pathname === '/tasks') {
    const body = await readJson(req);
    if (typeof body.title !== 'string' || !body.title.trim()) throw new HttpError(400, 'title is required');
    if (typeof body.prompt !== 'string' || !body.prompt.trim()) throw new HttpError(400, 'prompt is required');
    return json(res, 202, startBackgroundTask(deps, body.title.trim(), body.prompt.trim()));
  }
  if (req.method === 'POST' && parts[0] === 'tasks' && parts[2] === 'cancel' && parts.length === 3) {
    return json(res, 200, cancelTask(db, parts[1]));
  }
  if (req.method === 'GET' && pathname === '/artifacts') {
    return json(
      res,
      200,
      db.prepare('SELECT id, thread_id, title, kind, content, created_at FROM artifacts ORDER BY created_at DESC').all(),
    );
  }
  if (req.method === 'POST' && pathname === '/artifacts') {
    const body = await readJson(req);
    if (typeof body.title !== 'string' || !body.title.trim()) throw new HttpError(400, 'title is required');
    if (typeof body.content !== 'string') throw new HttpError(400, 'content is required');
    const id = crypto.randomUUID();
    const kind = typeof body.kind === 'string' && body.kind.trim() ? body.kind.trim() : 'note';
    const created_at = Date.now();
    db.prepare('INSERT INTO artifacts (id, thread_id, title, kind, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      id,
      null,
      body.title.trim(),
      kind,
      body.content,
      created_at,
    );
    return json(res, 201, { id, thread_id: null, title: body.title.trim(), kind, content: body.content, created_at });
  }
  if (req.method === 'DELETE' && parts[0] === 'artifacts' && parts.length === 2) {
    const resDel = db.prepare('DELETE FROM artifacts WHERE id = ?').run(parts[1]);
    if (resDel.changes === 0) throw new HttpError(404, 'artifact not found');
    return json(res, 200, { deleted: true, id: parts[1] });
  }
  if (req.method === 'GET' && pathname === '/memory') {
    const rows = db.prepare('SELECT key, value, updated_at FROM memory ORDER BY updated_at DESC, key ASC').all() as Array<{
      key: string;
      value: string;
      updated_at: number;
    }>;
    return json(
      res,
      200,
      rows.map((r) => ({ id: r.key, key: r.key, value: r.value, updated_at: r.updated_at })),
    );
  }
  if (req.method === 'DELETE' && parts[0] === 'memory' && parts.length === 2) {
    const key = decodeURIComponent(parts[1]);
    const resDel = db.prepare('DELETE FROM memory WHERE key = ?').run(key);
    if (resDel.changes === 0) throw new HttpError(404, 'memory not found');
    return json(res, 200, { deleted: true, id: key });
  }
  if (req.method === 'GET' && pathname === '/reminders') {
    return json(res, 200, listReminders(db));
  }
  if (req.method === 'POST' && pathname === '/reminders') {
    const body = await readJson(req);
    if (typeof body.title !== 'string') throw new HttpError(400, 'title is required');
    return json(res, 201, createReminder(db, { title: body.title, trigger_at: body.trigger_at, repeat: body.repeat }));
  }
  if (req.method === 'DELETE' && parts[0] === 'reminders' && parts.length === 2) {
    deleteReminder(db, parts[1]);
    return json(res, 200, { deleted: true, id: parts[1] });
  }
  if (req.method === 'GET' && pathname === '/goals') {
    return json(res, 200, listGoals(db));
  }
  if (req.method === 'POST' && pathname === '/goals') {
    const body = await readJson(req);
    if (typeof body.title !== 'string') throw new HttpError(400, 'title is required');
    const steps = Array.isArray(body.steps) ? body.steps.filter((s): s is string => typeof s === 'string') : [];
    return json(res, 201, createGoal(db, body.title, steps));
  }
  if (req.method === 'POST' && parts[0] === 'goals' && parts[2] === 'steps' && parts.length === 4) {
    const body = await readJson(req);
    if (typeof body.done !== 'boolean') throw new HttpError(400, 'done must be a boolean');
    return json(res, 200, updateGoalStep(db, parts[1], Number(parts[3]), body.done));
  }
  if (req.method === 'DELETE' && parts[0] === 'goals' && parts.length === 2) {
    deleteGoal(db, parts[1]);
    return json(res, 200, { deleted: true, id: parts[1] });
  }
  if (req.method === 'POST' && pathname === '/documents') {
    const body = await readJson(req);
    if (typeof body.filename !== 'string') throw new HttpError(400, 'filename is required');
    if (typeof body.text !== 'string') throw new HttpError(400, 'text is required');
    return json(res, 201, saveUploadedDocument(db, body.filename, body.text));
  }
  if (req.method === 'GET' && pathname === '/activity') {
    const logFile = deps.auditLogPath ?? join(process.cwd(), 'logs', 'actions.log');
    const actions = existsSync(logFile)
      ? readFileSync(logFile, 'utf8')
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(-50)
          .reverse()
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return { raw: line };
            }
          })
      : [];
    const approvals = (
      db
        .prepare('SELECT id, thread_id, tool, args, status, created_at, decided_at FROM approvals ORDER BY created_at DESC LIMIT 50')
        .all() as Array<Record<string, unknown> & { args: string }>
    ).map((r) => ({ ...r, args: JSON.parse(r.args) }));
    return json(res, 200, { actions, approvals });
  }
  if (req.method === 'GET' && pathname === '/proactive/feed') {
    return json(res, 200, listProactiveFeed(db));
  }
  if (req.method === 'POST' && pathname === '/proactive/briefing') {
    const item = await runMorningBriefing(deps);
    return json(res, 200, item);
  }
  if (req.method === 'POST' && pathname === '/proactive/scan') {
    const scan = await runConflictWatcher(deps);
    return json(res, 200, scan);
  }
  if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'actions' && parts.length === 4) {
    const actionId = parts[2];
    const verb = parts[3];
    if (verb === 'execute') {
      const row = db
        .prepare('SELECT id, thread_id, tool, args, status FROM approvals WHERE id = ?')
        .get(actionId) as { id: string; thread_id: string; tool: string; args: string; status: string } | undefined;
      if (!row) throw new HttpError(404, 'action not found');
      if (row.status !== 'pending') throw new HttpError(409, `action already ${row.status}`);
      const tool = findTool(row.tool);
      if (!tool) throw new HttpError(400, `unknown tool ${row.tool}`);
      db.prepare('UPDATE approvals SET status = ?, decided_at = ? WHERE id = ?').run('approved', Date.now(), actionId);
      const result = await tool.run(JSON.parse(row.args) as Record<string, unknown>, { db, threadId: row.thread_id });
      db.prepare("UPDATE proactive_feed SET status = 'executed' WHERE action_id = ?").run(actionId);
      return json(res, 200, { ok: true, id: actionId, status: 'executed', result });
    }
    if (verb === 'dismiss') {
      const approval = db.prepare('SELECT status FROM approvals WHERE id = ?').get(actionId) as
        | { status: string }
        | undefined;
      if (approval && approval.status === 'pending') {
        db.prepare('UPDATE approvals SET status = ?, decided_at = ? WHERE id = ?').run('denied', Date.now(), actionId);
      }
      const feedRes = db
        .prepare("UPDATE proactive_feed SET status = 'dismissed' WHERE id = ? OR action_id = ?")
        .run(actionId, actionId);
      if (!approval && feedRes.changes === 0) throw new HttpError(404, 'action not found');
      return json(res, 200, { ok: true, id: actionId, status: 'dismissed' });
    }
  }
  throw new HttpError(404, 'not found');
}

function authorized(req: IncomingMessage, token: string | null): boolean {
  if (!token) return true; // only allowed when bound to 127.0.0.1 (enforced in loadConfig)
  const got = Buffer.from(req.headers.authorization ?? '');
  const want = Buffer.from(`Bearer ${token}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

function startSse(res: ServerResponse) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
}

function sse(res: ServerResponse, e: AgentEvent) {
  res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const ct = (req.headers['content-type'] ?? '').toLowerCase();
  if (!ct.includes('application/json')) {
    throw new HttpError(415, 'Content-Type must be application/json');
  }
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'body too large');
    chunks.push(chunk);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch {}
  throw new HttpError(400, 'invalid JSON body');
}
