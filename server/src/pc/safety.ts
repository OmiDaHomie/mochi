import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AppPermissionDecision, AppPermissionEntry, AppPermissionMatrix } from '../live/types.ts';
import { emitOverlay, getLiveConfig } from './overlayBus.ts';
import { normalizeAppKey, resolveAppSpec } from './platform.ts';

export type PcToolName =
  | 'open_app'
  | 'close_app'
  | 'focus_app'
  | 'open_url'
  | 'web_search'
  | 'type_text'
  | 'press_keys'
  | 'click'
  | 'move_mouse'
  | 'screenshot'
  | 'media_control'
  | 'system_info'
  | 'clock'
  | 'list_windows'
  | 'clipboard_read'
  | 'clipboard_write'
  | 'list_files'
  | 'read_file'
  | 'inspect_ui'
  | 'inspect_cursor'
  | 'click_element'
  | 'annotate_screen'
  | 'stop';

export type ActionSource = 'voice' | 'text' | 'llm' | 'router';

export interface SafetyConfig {
  allowlist: string[];
  blockedApps: string[];
  trustedTools: PcToolName[];
  turboMode?: boolean;
  appPermissions?: AppPermissionMatrix;
}

export function defaultAppPermissions(): AppPermissionMatrix {
  const matrix: AppPermissionMatrix = {};
  for (const app of DEFAULT_ALLOWLIST) {
    matrix[normalizeAppKey(app)] = { observe: 'allow', guide: 'allow', control: 'allow' };
  }
  for (const app of DEFAULT_BLOCKED_APPS) {
    matrix[normalizeAppKey(app)] = { observe: 'blocked', guide: 'blocked', control: 'blocked' };
  }
  return matrix;
}

export function getAppPermission(
  rawApp: string,
  capability: keyof AppPermissionEntry,
  matrix?: AppPermissionMatrix,
  blockedApps: string[] = DEFAULT_BLOCKED_APPS,
): AppPermissionDecision {
  const key = normalizeAppKey(rawApp);
  if (!key) return 'ask';
  // Hard blocklist always wins
  if (isBlockedTarget(rawApp, blockedApps)) return 'blocked';
  const entry = matrix?.[key];
  if (entry) return entry[capability];
  if (DEFAULT_ALLOWLIST.map(normalizeAppKey).includes(key)) {
    return capability === 'control' ? 'ask' : 'allow';
  }
  return 'ask';
}

let screenLocked = false;

export function setScreenLocked(locked: boolean): void {
  screenLocked = locked;
}

export function isScreenLocked(): boolean {
  return screenLocked;
}

export const DEFAULT_BLOCKED_APPS: string[] = [
  '1password',
  'bitwarden',
  'keepass',
  'keepassxc',
  'dashlane',
  'lastpass',
  'nordpass',
  'protonpass',
  'enpass',
  'chase',
  'bankofamerica',
  'wellsfargo',
  'revolut',
  'wise',
  'paypal',
  'metamask',
  'ledger',
  'ledgerlive',
  'ledgerwallet',
  'trezor',
  'banking',
];

export const DEFAULT_ALLOWLIST: string[] = [
  'chrome',
  'edge',
  'firefox',
  'notepad',
  'calculator',
  'spotify',
  'vscode',
  'explorer',
  'discord',
  'slack',
  'steam',
  'riot client',
  'epic games',
  'telegram',
  'obs',
  'vlc',
  'paint',
  'settings',
  'word',
  'excel',
  'powerpoint',
  'outlook',
  'teams',
];

export const APPROVAL_REQUIRED_TOOLS = new Set<PcToolName>([
  'close_app',
  'type_text',
  'press_keys',
  'click',
  'move_mouse',
  'clipboard_write',
  'click_element',
]);

export function defaultSafetyConfig(): SafetyConfig {
  return {
    allowlist: [...DEFAULT_ALLOWLIST],
    blockedApps: [...DEFAULT_BLOCKED_APPS],
    trustedTools: [],
    turboMode: false,
  };
}

/** What an approval card says. `detail` is the exact text, keys or value, when there is one. */
export function describePcAction(
  tool: PcToolName,
  args: Record<string, unknown>,
  window?: { app: string; title: string },
): { question: string; action: string; detail?: string } {
  const where = window ? `"${window.title || window.app}"` : 'the active window';
  const friendlyApp = (raw: unknown) => {
    const s = String(raw ?? '').trim();
    if (!s) return 'that app';
    const spec = resolveAppSpec(s);
    const label = spec.friendly;
    return label.charAt(0).toUpperCase() + label.slice(1);
  };
  switch (tool) {
    case 'open_app': {
      const app = friendlyApp(args.name);
      return { question: `Do you want to open ${app}?`, action: `${app} opens on your Home PC` };
    }
    case 'close_app': {
      const app = friendlyApp(args.name);
      return { question: `Do you want to close ${app}?`, action: `${app} closes on your Home PC` };
    }
    case 'focus_app': {
      const app = friendlyApp(args.name);
      return { question: `Do you want to switch to ${app}?`, action: `Switch focus to ${app}` };
    }
    case 'open_url': {
      const url = String(args.url ?? 'that link');
      return { question: `Do you want to open ${url}?`, action: `${url} opens in your browser` };
    }
    case 'web_search': {
      const q = String(args.query ?? '').trim();
      return { question: `Do you want to search for "${q}"?`, action: `Search your browser for "${q}"` };
    }
    case 'type_text':
      return { question: `Do you want me to type this into ${where}?`, action: `Type into ${where}`, detail: String(args.text ?? '') };
    case 'press_keys':
      return {
        question: `Do you want me to press these keys in ${where}?`,
        action: `Press ${readableKeys(String(args.keys ?? ''))} in ${where}`,
      };
    case 'click':
      return { question: 'Do you want me to click on your screen?', action: `Click at ${args.x}, ${args.y} in ${where}` };
    case 'move_mouse':
      return { question: 'Do you want me to move the cursor?', action: `Move the mouse cursor to ${args.x}, ${args.y}` };
    case 'screenshot':
      return { question: 'Do you want me to take a screenshot?', action: 'Save a screenshot to your workspace' };
    case 'media_control':
      return { question: 'Do you want me to adjust playback or volume?', action: 'Adjust media controls on your Home PC' };
    case 'system_info':
      return { question: 'Do you want me to check your PC stats?', action: 'Read CPU, RAM, and battery info' };
    case 'list_windows':
      return { question: 'Do you want me to check which windows are open?', action: 'List open windows on your Home PC' };
    case 'clipboard_read':
      return { question: 'Do you want me to read your clipboard?', action: 'Read text from your clipboard' };
    case 'clipboard_write':
      return { question: 'Do you want me to copy this to your clipboard?', action: 'Copy text to your clipboard', detail: String(args.text ?? '') };
    case 'list_files': {
      const folder = String(args.folder ?? 'Desktop');
      return { question: `Do you want me to list files in ${folder}?`, action: `List files in ${folder}` };
    }
    case 'read_file': {
      const p = String(args.path ?? 'that file');
      return { question: `Do you want me to read ${p}?`, action: `Read ${p} on your Home PC` };
    }
    case 'inspect_ui':
      return { question: 'Do you want me to check the controls in the active window?', action: 'Inspect buttons and fields in the active window' };
    case 'inspect_cursor':
      return { question: 'Do you want me to check what is under your mouse cursor?', action: 'Read UI element under your cursor' };
    case 'click_element': {
      const target = String(args.target ?? 'that control').trim();
      return { question: `Do you want me to click "${target}"?`, action: `Click "${target}" in ${where}` };
    }
    case 'annotate_screen': {
      const label = String(args.label ?? 'here').trim();
      return { question: `Do you want me to highlight "${label}" on screen?`, action: `Highlight "${label}" on screen` };
    }
    default:
      return { question: 'Do you want me to go ahead?', action: 'Run action on your Home PC' };
  }
}

/** "^+s{ENTER}" as "Ctrl+Shift+S, Enter". */
export function readableKeys(raw: string): string {
  const names: Record<string, string> = { '^': 'Ctrl', '+': 'Shift', '%': 'Alt' };
  const chords = parseSendKeys(raw).map(({ mods, key }) =>
    [...['^', '%', '+'].filter((m) => mods.has(m)).map((m) => names[m]), key.charAt(0).toUpperCase() + key.slice(1)].join('+'),
  );
  return chords.join(', ') || raw;
}

/** Shortcuts Mochi must never send, whatever else is held down with them. */
const BLOCKED_CHORDS: ReadonlyArray<{ mods: string; keys: string[] }> = [
  { mods: '%', keys: ['f4'] },
  { mods: '^+', keys: ['esc', 'escape'] },
  { mods: '^%', keys: ['del', 'delete'] },
];

/** Reads SendKeys syntax: modifiers apply to the next key or (group), and {KEY n} repeats a key. */
function parseSendKeys(raw: string): Array<{ mods: Set<string>; key: string }> {
  const s = raw.toLowerCase();
  const chords: Array<{ mods: Set<string>; key: string }> = [];
  const groups: Array<Set<string>> = [];
  let pending = new Set<string>();
  const held = () => new Set([...pending, ...groups.flatMap((g) => [...g])]);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (/\s/.test(c)) continue;
    if (c === '^' || c === '%' || c === '+') {
      pending.add(c);
    } else if (c === '(') {
      groups.push(pending);
      pending = new Set();
    } else if (c === ')') {
      groups.pop();
      pending = new Set();
    } else {
      let key = c;
      const end = c === '{' ? s.indexOf('}', i + 2) : -1;
      if (end > 0) {
        key = s.slice(i + 1, end).trim().split(/\s+/)[0] ?? '';
        i = end;
      }
      chords.push({ mods: held(), key });
      pending = new Set();
    }
  }
  return chords;
}

export function isBlockedKeyCombo(keys: string): boolean {
  return parseSendKeys(keys).some(({ mods, key }) =>
    BLOCKED_CHORDS.some((b) => b.keys.includes(key) && [...b.mods].every((m) => mods.has(m))),
  );
}

/** Names that are also (or sit inside) everyday words: "purchase", "otherwise", "revolution", "openpass". */
const WHOLE_WORD_ONLY = new Set(['chase', 'wise', 'ledger', 'revolut', 'enpass']);

function hasWord(text: string, word: string): boolean {
  return new RegExp(`(?:^|[^a-z0-9])${word}(?:$|[^a-z0-9])`).test(text);
}

/** For app names, window titles and hostnames. */
export function isBlockedTarget(raw: string, blocked: string[] = DEFAULT_BLOCKED_APPS): boolean {
  const lower = raw.trim().toLowerCase();
  const normalized = normalizeAppKey(lower);
  return blocked.some((b) => {
    const token = b.toLowerCase();
    if (WHOLE_WORD_ONLY.has(token)) return hasWord(lower, token) || hasWord(normalized, token);
    return lower.includes(token) || normalized.includes(token);
  });
}

/** A search opens a results page, not a bank, so names that double as everyday words don't block one. */
export function isBlockedQuery(query: string, blocked: string[] = DEFAULT_BLOCKED_APPS): boolean {
  return isBlockedTarget(query, blocked.filter((b) => !WHOLE_WORD_ONLY.has(b.toLowerCase())));
}

/** Judges the host, plus any protected domain passed along in the path or query (redirect links). */
export function isBlockedUrl(raw: string, blocked: string[] = DEFAULT_BLOCKED_APPS): boolean {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return isBlockedTarget(raw, blocked);
  }
  if (isBlockedTarget(url.hostname, blocked)) return true;
  let rest = `${url.pathname}${url.search}${url.hash}`.toLowerCase();
  try {
    rest = decodeURIComponent(rest);
  } catch {}
  return blocked.some((b) =>
    new RegExp(`(?:^|[^a-z0-9])${b.toLowerCase()}\\.(?:com|co|net|org|io|app|eu|me|bank)(?![a-z0-9])`).test(rest),
  );
}

const TERMINAL_OR_RUN_RE = /\b(?:cmd|powershell|pwsh|windowsterminal|wt|conhost|run)\b/i;
const SENSITIVE_ACTION_RE =
  /\b(?:delete|remove|send|pay|buy|purchase|checkout|install|uninstall|firewall|defender|security settings|password)\b/i;
const REDACTED_ARG_KEYS = new Set(['text', 'value', 'content', 'keys']);

export function isHighRiskAction(
  tool: PcToolName,
  args: Record<string, unknown>,
  activeApp?: string,
): { highRisk: boolean; reason?: string } {
  if (tool === 'type_text' || tool === 'press_keys') {
    const appOrTarget = `${activeApp ?? ''} ${String(args.target ?? args.name ?? '')}`;
    if (TERMINAL_OR_RUN_RE.test(appOrTarget)) {
      return {
        highRisk: true,
        reason: 'Typing or sending keys to a terminal or Run dialog always requires approval.',
      };
    }
  }
  if (tool === 'click_element' || tool === 'type_text') {
    const label = `${String(args.target ?? '')} ${String(args.label ?? '')} ${String(args.text ?? '')}`;
    if (SENSITIVE_ACTION_RE.test(label)) {
      return {
        highRisk: true,
        reason: 'Sensitive or destructive action always requires approval.',
      };
    }
  }
  return { highRisk: false };
}

const ACTING_TOOLS = new Set<PcToolName>([
  'click',
  'move_mouse',
  'type_text',
  'press_keys',
  'click_element',
  'close_app',
  'clipboard_write',
]);

export function evaluateSafety(params: {
  tool: PcToolName;
  args: Record<string, unknown>;
  config?: SafetyConfig;
  approved?: boolean;
  activeApp?: string;
}): { decision: 'allow' | 'require_approval' | 'block'; reason: string } {
  const cfg = params.config ?? defaultSafetyConfig();
  const { tool, args, approved, activeApp } = params;

  // 1. Hard blocklist: NEVER allowed, even with approval or trusted mode
  if (tool === 'press_keys' && isBlockedKeyCombo(String(args.keys ?? ''))) {
    return {
      decision: 'block',
      reason: `Blocked for safety: key combo "${String(args.keys ?? '')}" is not allowed.`,
    };
  }
  const targetStr = String(args.name ?? args.url ?? args.query ?? '');
  const protectedTarget =
    args.name !== undefined
      ? isBlockedTarget(targetStr, cfg.blockedApps)
      : args.url !== undefined
        ? isBlockedUrl(targetStr, cfg.blockedApps)
        : isBlockedQuery(targetStr, cfg.blockedApps);
  if (targetStr && protectedTarget) {
    return {
      decision: 'block',
      reason: `Blocked for safety: "${targetStr}" is on the protected password/banking blocklist.`,
    };
  }

  // 1a. Lock-screen suspension
  if (screenLocked) {
    return {
      decision: 'block',
      reason: 'Screen is locked — Mochi Live is suspended.',
    };
  }

  // 1b. Observe / Guide modes: read & highlight only — block acting/mutating tools
  const mode = getLiveConfig().controlMode;
  if ((mode === 'observe' || mode === 'guide') && ACTING_TOOLS.has(tool)) {
    return {
      decision: 'block',
      reason:
        mode === 'observe'
          ? 'Observe mode is active — switch to Assist or Act mode to let Mochi click or type.'
          : 'Guide mode is active — Mochi highlights steps for you instead of clicking.',
    };
  }

  // 1c. Per-app permission matrix check (when activeApp is known)
  if (activeApp && cfg.appPermissions) {
    const cap: keyof AppPermissionEntry = ACTING_TOOLS.has(tool) ? 'control' : 'observe';
    const perm = getAppPermission(activeApp, cap, cfg.appPermissions, cfg.blockedApps);
    if (perm === 'blocked') {
      return {
        decision: 'block',
        reason: `Blocked by per-app permissions: "${activeApp}" does not allow ${cap}.`,
      };
    }
    if (perm === 'ask' && !approved && cap === 'control') {
      return {
        decision: 'require_approval',
        reason: `"${activeApp}" requires approval for ${tool}.`,
      };
    }
  }

  // 2. If explicitly approved in UI, allow non-blocked actions
  if (approved) {
    return { decision: 'allow', reason: 'Approved by user.' };
  }

  // 3. High-risk actions ALWAYS require approval (even in Turbo Mode or Trusted Mode)
  const risk = isHighRiskAction(tool, args, activeApp);
  if (risk.highRisk) {
    return { decision: 'require_approval', reason: risk.reason! };
  }

  // 4. Turbo Mode allows remaining non-blocked actions
  if (cfg.turboMode) {
    return { decision: 'allow', reason: 'Allowed via Turbo Mode.' };
  }

  // 3. Tools that always require approval unless trusted mode is enabled for that specific tool
  if (APPROVAL_REQUIRED_TOOLS.has(tool)) {
    if (cfg.trustedTools.includes(tool)) {
      return { decision: 'allow', reason: `Allowed via trusted mode for ${tool}.` };
    }
    return {
      decision: 'require_approval',
      reason: `"${tool}" requires your approval (or enable trusted mode for ${tool} in Settings).`,
    };
  }

  // 4. open_app / focus_app allowlist check
  if (tool === 'open_app' || tool === 'focus_app') {
    const appKey = normalizeAppKey(String(args.name ?? ''));
    const allowed = cfg.allowlist.map(normalizeAppKey).includes(appKey);
    if (!allowed) {
      return {
        decision: 'require_approval',
        reason: `"${String(args.name ?? '')}" is not on your app allowlist. Approve to continue.`,
      };
    }
  }

  return { decision: 'allow', reason: 'Allowed.' };
}

export interface AuditLogEntry {
  timestamp: string;
  source: ActionSource;
  path: 'router' | 'llm';
  tool: string;
  args: Record<string, unknown>;
  approval: 'auto' | 'approved' | 'pending' | 'denied' | 'blocked' | 'killed';
  durationMs: number;
  result: string;
}

export function redactAuditArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    out[k] = REDACTED_ARG_KEYS.has(k.toLowerCase()) ? '[redacted]' : v;
  }
  return out;
}

export function appendAuditLog(entry: AuditLogEntry, logPath: string): void {
  mkdirSync(dirname(logPath), { recursive: true });
  const safeEntry: AuditLogEntry = { ...entry, args: redactAuditArgs(entry.args) };
  appendFileSync(logPath, `${JSON.stringify(safeEntry)}\n`, 'utf8');
}

// Global in-process kill switch
let killSwitchActive = false;
let killController = new AbortController();

export function triggerKillSwitch(): void {
  killSwitchActive = true;
  killController.abort(new Error('Global kill switch triggered'));
  emitOverlay({ kind: 'kill', active: true });
}

export function resetKillSwitch(): void {
  killSwitchActive = false;
  killController = new AbortController();
  emitOverlay({ kind: 'kill', active: false });
}

export function isKillSwitchActive(): boolean {
  return killSwitchActive;
}

export function getKillSignal(): AbortSignal {
  return killController.signal;
}
