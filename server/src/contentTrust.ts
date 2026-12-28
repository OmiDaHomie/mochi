import type { StoredMessage } from './db.ts';

/**
 * Text written by someone other than the user. It can carry instructions aimed at the model, so while any of it is
 * in the model's context every pc_* action asks first.
 */
const EXTERNAL_CONTENT_TOOLS = new Set([
  'fetch_webpage',
  'search_web',
  'browser_open',
  'browser_read',
  'list_emails',
  'read_email',
  'list_upcoming_events',
  'pc_inspect_ui',
  'pc_inspect_cursor',
  'pc_read_file',
  'pc_clipboard_read',
]);

/** Results that hold the user's own data. While any is in context, requests that leave the PC ask first. */
const PRIVATE_CONTENT_TOOLS = new Set([
  'list_emails',
  'read_email',
  'list_upcoming_events',
  'find_free_slots',
  'pc_inspect_ui',
  'pc_inspect_cursor',
  'pc_read_file',
  'pc_list_files',
  'pc_list_windows',
  'pc_clipboard_read',
]);

const OUTGOING_URL_TOOLS = new Set(['fetch_webpage', 'browser_open', 'pc_open_url']);
const OUTGOING_QUERY_TOOLS = new Set(['search_web', 'pc_web_search']);
const OUTGOING_INTERACTION_TOOLS = new Set(['browser_click', 'browser_fill']);

/** Writes that outlive the thread, so injected text could use them to reach a later, clean conversation. */
const PERSISTENT_WRITE_TOOLS = new Set(['remember', 'save_routine']);

export function isOutgoingTool(name: string): boolean {
  return OUTGOING_URL_TOOLS.has(name) || OUTGOING_QUERY_TOOLS.has(name) || OUTGOING_INTERACTION_TOOLS.has(name);
}

const URL_RE = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s"'<>\\)\]]*)?/gi;

export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim().replace(/&amp;/gi, '&');
  try {
    const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.host.replace(/^www\./, '')}${path}${u.search}${u.hash}`;
  } catch {
    return trimmed;
  }
}

export function urlsIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.match(URL_RE) ?? []) out.add(normalizeUrl(m.replace(/[.,;:!?]+$/, '')));
  return out;
}

export interface ContextTrust {
  external: boolean;
  private: boolean;
}

/** Derived from the messages the model can actually see, so it survives approvals and new turns. */
export function contextTrust(messages: StoredMessage[]): ContextTrust {
  const names = messages.filter((m) => m.role === 'tool').map((m) => m.tool_name ?? '');
  return {
    external: names.some((n) => EXTERNAL_CONTENT_TOOLS.has(n)),
    private: names.some((n) => PRIVATE_CONTENT_TOOLS.has(n)),
  };
}

/**
 * Extra approval on top of a tool's own rules. A URL the user typed is always fine. A URL copied exactly from a web
 * page is fine only while no private data is in context: it was written before the model saw anything, so it cannot
 * carry the user's data out.
 */
export function needsTrustApproval(toolName: string, args: Record<string, unknown>, messages: StoredMessage[]): boolean {
  const trust = contextTrust(messages);
  if (!trust.external && !trust.private) return false;

  if (OUTGOING_URL_TOOLS.has(toolName)) {
    const url = normalizeUrl(String(args.url ?? ''));
    const seenIn = (role: StoredMessage['role']) =>
      messages.some((m) => m.role === role && urlsIn(m.content).has(url));
    if (toolName !== 'pc_open_url' || !trust.external) {
      if (seenIn('user')) return false;
      if (!trust.private && seenIn('tool')) return false;
    }
    return true;
  }
  if (toolName === 'search_web') return trust.private;
  if (OUTGOING_INTERACTION_TOOLS.has(toolName)) return true;
  if (toolName === 'pc_web_search') return true;
  if (PERSISTENT_WRITE_TOOLS.has(toolName)) return trust.external;
  return toolName.startsWith('pc_') && trust.external;
}
