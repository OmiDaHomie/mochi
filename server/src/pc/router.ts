import { join } from 'node:path';
import type { MediaAction, PlatformAdapter, WindowTarget } from './platform.ts';
import { findOnSite, parseBrowserSearch } from './browserSearch.ts';
import { APP_CATALOG, normalizeAppKey, resolveBrowser } from './platform.ts';
import { emitOverlay } from './overlayBus.ts';
import {
  appendAuditLog,
  defaultSafetyConfig,
  evaluateSafety,
  isBlockedTarget,
  isKillSwitchActive,
  type ActionSource,
  type PcToolName,
  type SafetyConfig,
} from './safety.ts';

export interface RoutedCommand {
  tool: PcToolName;
  args: Record<string, unknown>;
}

const WAKE_PREFIX = /^(?:(?:hey|ok|okay|hi|yo)\s+)?(?:mochi|puiu|moshe|mosh|mochy|much)[\s,.:!-]+/i;
const DOMAIN_LIKE = /^(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i;

export function stripWakePrefix(raw: string): string {
  return raw.trim().replace(WAKE_PREFIX, '').trim();
}

export function normalizeConversationalCommand(rawInput: string): string {
  let s = stripWakePrefix(rawInput).replace(/[.?!]+$/, '').trim();
  s = s.replace(/^(?:(?:can|could|would|will)\s+you\s+|you\s+)?(?:please\s+|kindly\s+)?(?:go ahead and\s+)?/i, '').trim();
  s = s.replace(/[,;:\s]+(?:for me(?:\s+please)?|please|right now|thanks|thank you)$/i, '').trim();
  s = s
    .replace(/^open up\b/i, 'open')
    .replace(/^(?:start|boot|fire) up\b/i, 'open')
    .replace(/^close (?:out|down)\b/i, 'close')
    .replace(/^shut down\b/i, 'close');
  return s.trim();
}

/** Deterministic <1ms router: matches common PC commands without touching the LLM. */
export function routeFastCommand(rawInput: string): RoutedCommand | null {
  const text = normalizeConversationalCommand(rawInput);
  if (!text) return null;
  const lower = text.toLowerCase();

  const search = parseBrowserSearch(text);
  if (search) return { tool: 'web_search', args: { ...search } };

  // Let other multi-step compound commands ("open notepad and ...") fall through to the LLM
  if (/\b(?:and|then)\b/i.test(lower)) return null;

  // Instant stop / cancel / clear overlay
  if (/^(?:stop|wait|cancel|abort|halt|clear(?:\s+overlay)?)$/i.test(lower)) {
    return { tool: 'stop', args: {} };
  }

  // Time
  if (/^(?:what(?:'s| is) the time|what time is it|current time|time)$/.test(lower)) {
    return { tool: 'clock', args: {} };
  }

  // System info
  if (/^(?:system info|pc stats|hardware info|battery(?: level| status)?|ram usage|cpu usage)$/.test(lower)) {
    return { tool: 'system_info', args: {} };
  }

  // Screenshot
  if (/^(?:take a )?screenshot(?:\s+now)?$/.test(lower)) {
    return { tool: 'screenshot', args: {} };
  }

  // Media controls
  if (/^(?:play\s*\/?\s*pause|play|pause|resume(?: music| media)?|stop music)$/.test(lower)) {
    return { tool: 'media_control', args: { action: 'play_pause' } };
  }
  if (/^(?:next(?: track| song)?|skip(?: track| song)?)$/.test(lower)) {
    return { tool: 'media_control', args: { action: 'next' } };
  }
  if (/^(?:previous(?: track| song)?|prev(?: track| song)?|go back a song)$/.test(lower)) {
    return { tool: 'media_control', args: { action: 'previous' } };
  }
  if (/^(?:volume up|turn(?:\s+the)?\s+volume up|louder)$/.test(lower)) {
    return { tool: 'media_control', args: { action: 'volume_up' } };
  }
  if (/^(?:volume down|turn(?:\s+the)?\s+volume down|quieter|softer)$/.test(lower)) {
    return { tool: 'media_control', args: { action: 'volume_down' } };
  }
  if (/^(?:mute|unmute|mute(?:\s+the)?\s+volume|toggle mute)$/.test(lower)) {
    return { tool: 'media_control', args: { action: 'mute' } };
  }

const CONVERSATION_WORDS = /\b(?:a|an|the|about|for|with|to|in|on|my|your|our|discussion|conversation|door|loop|mind|eyes|question|ticket|issue|tab)\b/i;

function looksLikeAppTarget(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const key = normalizeAppKey(trimmed);
  if (key in APP_CATALOG) return true;
  // Allow 1-4 word app/game names (e.g. "Riot Client", "Path of Exile 2", "Blender") without conversational clauses
  const words = trimmed.split(/\s+/);
  return words.length <= 4 && !CONVERSATION_WORDS.test(trimmed);
}

  // Close app
  const closeMatch = text.match(/^(?:close|quit|exit)\s+(.+)$/i);
  if (closeMatch && looksLikeAppTarget(closeMatch[1])) {
    return { tool: 'close_app', args: { name: normalizeAppKey(closeMatch[1]) } };
  }

  // Focus app
  const focusMatch = text.match(/^(?:focus|switch to|bring up)\s+(.+)$/i);
  if (focusMatch && looksLikeAppTarget(focusMatch[1])) {
    return { tool: 'focus_app', args: { name: normalizeAppKey(focusMatch[1]) } };
  }

  // Open website vs Open app
  const openMatch = text.match(/^(?:open|launch|start)\s+(.+)$/i);
  if (openMatch) {
    const target = openMatch[1].trim();
    const inBrowser = target.match(/^(\S+)\s+(?:in|on|with|using)\s+(.+)$/i);
    if (inBrowser && DOMAIN_LIKE.test(inBrowser[1]) && resolveBrowser(inBrowser[2])) {
      return { tool: 'open_url', args: { url: inBrowser[1], browser: inBrowser[2] } };
    }
    if (DOMAIN_LIKE.test(target)) {
      return { tool: 'open_url', args: { url: target } };
    }
    if (looksLikeAppTarget(target)) {
      return { tool: 'open_app', args: { name: normalizeAppKey(target) } };
    }
  }

  return null;
}

export const windowGone = (w: WindowTarget): string =>
  `Could not get back to ${w.title || w.app}, so nothing was done there.`;

/** Tools that act on whichever window is in front. */
const NEEDS_WINDOW = new Set<PcToolName>(['type_text', 'press_keys', 'click', 'move_mouse', 'click_element']);

/** The window a tool would act on, or undefined for tools that don't act on one. */
export async function windowFor(tool: PcToolName, adapter: PlatformAdapter): Promise<WindowTarget | undefined> {
  return NEEDS_WINDOW.has(tool) ? ((await adapter.typingTarget?.()) ?? undefined) : undefined;
}

/**
 * Typing goes to whatever window is in front, and after someone answers or writes to Mochi that is Mochi itself.
 * Goes back to the window they were working in first.
 */
async function goToTarget(tool: PcToolName, adapter: PlatformAdapter, target: WindowTarget | undefined, blocked: string[]): Promise<void> {
  if (!NEEDS_WINDOW.has(tool) || !adapter.focusWindow) return;
  if (!target) throw new Error('There is no open window to use.');
  if (isBlockedTarget(target.app, blocked) || isBlockedTarget(target.title, blocked)) {
    throw new Error(`Blocked for safety: ${target.app} is protected.`);
  }
  if (!(await adapter.focusWindow(target.handle))) throw new Error(windowGone(target));
}

export interface ExecutePcResult {
  status: 'executed' | 'require_approval' | 'blocked' | 'killed' | 'error';
  message: string;
  durationMs: number;
  data?: unknown;
  /** For require_approval: the window it would act on. */
  target?: WindowTarget;
}

export async function executePcAction(params: {
  tool: PcToolName;
  args: Record<string, unknown>;
  source: ActionSource;
  path: 'router' | 'llm';
  adapter: PlatformAdapter;
  config?: SafetyConfig;
  approved?: boolean;
  /** The window named on the approval card. */
  target?: WindowTarget;
  activeApp?: string;
  logPath?: string;
  screenshotsDir?: string;
}): Promise<ExecutePcResult> {
  const t0 = performance.now();
  const logPath = params.logPath ?? join(process.cwd(), 'logs', 'actions.log');
  const screenshotsDir = params.screenshotsDir ?? join(process.cwd(), 'workspace', 'screenshots');

  if (params.tool === 'stop') {
    emitOverlay({ kind: 'clear' });
    const durationMs = Math.max(1, Math.round(performance.now() - t0));
    const message = 'Stopped and cleared overlay.';
    appendAuditLog(
      {
        timestamp: new Date().toISOString(),
        source: params.source,
        path: params.path,
        tool: 'stop',
        args: params.args,
        approval: 'auto',
        durationMs,
        result: message,
      },
      logPath,
    );
    return { status: 'executed', message, durationMs };
  }

  if (isKillSwitchActive()) {
    const durationMs = Math.max(1, Math.round(performance.now() - t0));
    const message = 'Kill switch is active — action cancelled.';
    appendAuditLog(
      {
        timestamp: new Date().toISOString(),
        source: params.source,
        path: params.path,
        tool: params.tool,
        args: params.args,
        approval: 'killed',
        durationMs,
        result: message,
      },
      logPath,
    );
    return { status: 'killed', message, durationMs };
  }

  const target = params.target ?? (await windowFor(params.tool, params.adapter));
  const safety = evaluateSafety({
    tool: params.tool,
    args: params.args,
    config: params.config ?? defaultSafetyConfig(),
    approved: params.approved,
    activeApp: target?.app ?? params.activeApp,
  });

  if (safety.decision === 'block') {
    const durationMs = Math.max(1, Math.round(performance.now() - t0));
    appendAuditLog(
      {
        timestamp: new Date().toISOString(),
        source: params.source,
        path: params.path,
        tool: params.tool,
        args: params.args,
        approval: 'blocked',
        durationMs,
        result: safety.reason,
      },
      logPath,
    );
    return { status: 'blocked', message: safety.reason, durationMs };
  }

  if (safety.decision === 'require_approval') {
    const durationMs = Math.max(1, Math.round(performance.now() - t0));
    appendAuditLog(
      {
        timestamp: new Date().toISOString(),
        source: params.source,
        path: params.path,
        tool: params.tool,
        args: params.args,
        approval: 'pending',
        durationMs,
        result: safety.reason,
      },
      logPath,
    );
    return { status: 'require_approval', message: safety.reason, durationMs, target };
  }

  try {
    let data: unknown;
    let message = 'Done.';
    const { adapter, tool, args } = params;
    const browserArg = typeof args.browser === 'string' && args.browser ? args.browser : undefined;

    await goToTarget(tool, adapter, target, (params.config ?? defaultSafetyConfig()).blockedApps);

    switch (tool) {
      case 'clock': {
        const now = new Date();
        message = `It's ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;
        data = { iso: now.toISOString(), formatted: message };
        break;
      }
      case 'open_app': {
        const r = await adapter.openApp(String(args.name ?? ''));
        data = r;
        message = r.message;
        break;
      }
      case 'close_app': {
        const r = await adapter.closeApp(String(args.name ?? ''));
        data = r;
        message = r.message;
        break;
      }
      case 'focus_app': {
        const r = await adapter.focusApp(String(args.name ?? ''));
        data = r;
        message = r.message;
        break;
      }
      case 'open_url': {
        const r = await adapter.openUrl(String(args.url ?? ''), browserArg);
        data = r;
        message = r.message;
        break;
      }
      case 'web_search': {
        const query = String(args.query ?? '').trim();
        const site = typeof args.site === 'string' ? args.site.trim() : '';
        // Looked up first, so only the page they want opens and not a list of results as well.
        const page = site ? await findOnSite(query, site, params.config) : null;
        if (isKillSwitchActive()) throw new Error('Stopped.');
        const r = page
          ? await adapter.openUrl(page.url, browserArg)
          : await adapter.webSearch(site ? `${query} ${site}` : query, browserArg);
        data = r;
        message = page ? `Opened "${page.title}" on ${new URL(page.url).hostname.replace(/^www\./, '')}.` : r.message;
        break;
      }
      case 'type_text': {
        const r = await adapter.typeText(String(args.text ?? ''));
        data = r;
        message = r.message;
        break;
      }
      case 'press_keys': {
        const r = await adapter.pressKeys(String(args.keys ?? ''));
        data = r;
        message = r.message;
        break;
      }
      case 'click': {
        const r = await adapter.click(Number(args.x ?? 0), Number(args.y ?? 0));
        data = r;
        message = r.message;
        break;
      }
      case 'move_mouse': {
        const r = await adapter.moveMouse(Number(args.x ?? 0), Number(args.y ?? 0));
        data = r;
        message = r.message;
        break;
      }
      case 'screenshot': {
        const r = await adapter.screenshot(screenshotsDir);
        data = r;
        message = r.message;
        break;
      }
      case 'media_control': {
        const r = await adapter.mediaControl(String(args.action ?? 'play_pause') as MediaAction);
        data = r;
        message = r.message;
        break;
      }
      case 'system_info': {
        const r = await adapter.systemInfo();
        data = r;
        message = `${r.os} • ${r.cpuCores} cores • ${r.ramFreeGb}/${r.ramTotalGb} GB RAM free${
          r.batteryPercent !== null ? ` • ${r.batteryPercent}% battery` : ''
        }`;
        break;
      }
    }

    const durationMs = Math.max(1, Math.round(performance.now() - t0));
    appendAuditLog(
      {
        timestamp: new Date().toISOString(),
        source: params.source,
        path: params.path,
        tool: params.tool,
        args: params.args,
        approval: params.approved ? 'approved' : 'auto',
        durationMs,
        result: message,
      },
      logPath,
    );
    return { status: 'executed', message, durationMs, data };
  } catch (err) {
    const durationMs = Math.max(1, Math.round(performance.now() - t0));
    const message = err instanceof Error ? err.message : 'PC action failed.';
    appendAuditLog(
      {
        timestamp: new Date().toISOString(),
        source: params.source,
        path: params.path,
        tool: params.tool,
        args: params.args,
        approval: params.approved ? 'approved' : 'auto',
        durationMs,
        result: `ERROR: ${message}`,
      },
      logPath,
    );
    return { status: 'error', message, durationMs };
  }
}
