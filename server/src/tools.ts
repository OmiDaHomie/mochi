import {
  createEvent,
  deleteEvent,
  findFreeSlots,
  listUpcomingEvents,
  rescheduleEvent,
} from './calendar.ts';
import type { Db } from './db.ts';
import { listRecentEmails, readEmail } from './gmail.ts';
import { addNotebookFact, forgetNotebookFact, loadNotebook, looksLikeCredential } from './notebook.ts';
import { fetchWebpage, searchAndRead } from './pc/browser.ts';
import { listOpenWindows, listUserFiles, readClipboard, readUserFile, writeClipboard } from './pc/desktopFiles.ts';
import type { PlatformAdapter } from './pc/platform.ts';
import { browserClick, browserClose, browserFill, browserOpen, browserRead } from './pc/playwrightBrowser.ts';
import { executePcAction, windowGone } from './pc/router.ts';
import { emitOverlay } from './pc/overlayBus.ts';
import { APPROVAL_REQUIRED_TOOLS, type PcToolName, type SafetyConfig } from './pc/safety.ts';
import { clickUiElement, getLastUiSnapshot, inspectActiveWindow, inspectUnderCursor } from './pc/uiAutomation.ts';
import type { WindowTarget } from './pc/platform.ts';
import { createPlatformAdapter, currentAdapter } from './pc/windows.ts';
import { createNote, createWorkspaceTask } from './workspaceItems.ts';
import { createReminder, deleteReminderByQuery, listReminders } from './reminders.ts';
import { deleteRoutine, listRoutines, saveRoutine, type RoutineStep } from './routines.ts';

export interface ToolContext {
  db: Db;
  threadId: string;
  pcAdapter?: PlatformAdapter;
  safetyConfig?: SafetyConfig;
  auditLogPath?: string;
  approved?: boolean;
  /** The window that was in front when the person was asked. */
  target?: WindowTarget;
}

export interface Tool {
  name: string;
  description: string;
  parameters: { type: 'object'; properties: Record<string, { type: string; description: string }>; required: string[] };
  /** Must be true for anything that sends, pays or books. The loop pauses for user approval before `run`. */
  requiresApproval: boolean;
  /** True when `run` writes its own audit entry (tools that go through executePcAction). */
  selfAudited?: boolean;
  run(args: Record<string, unknown>, ctx: ToolContext): unknown;
}

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
export const num = (v: unknown, fallback: number): number => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const parsed = Number(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
};

/** The Tasks screen groups by day. Models sometimes send a full timestamp, or just "tomorrow". */
function dueDay(raw: string, now = new Date()): string | null {
  const text = raw.trim();
  const day = /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0];
  if (day) return day;
  const offset = { today: 0, tonight: 0, tomorrow: 1 }[text.toLowerCase()];
  if (offset === undefined) return text || null;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function normalizeEmittedCard(args: Record<string, unknown>): unknown {
  if (args.card && typeof args.card === 'object' && !Array.isArray(args.card)) {
    return args.card;
  }
  const type = str(args.card_type || args.type, 'checklist').toLowerCase();
  const title = str(args.title, 'Details');
  const rawItems = Array.isArray(args.items) ? args.items : [];

  switch (type) {
    case 'checklist':
      return {
        type: 'checklist',
        title,
        items: rawItems.map((it) =>
          typeof it === 'string' ? { text: it, done: false } : it,
        ),
      };
    case 'timeline':
      return {
        type: 'timeline',
        title,
        stops: rawItems.map((it) => (typeof it === 'string' ? { label: it } : it)),
      };
    case 'places':
      return {
        type: 'places',
        title,
        items: rawItems.map((it) => (typeof it === 'string' ? { name: it } : it)),
      };
    case 'summary':
      return {
        type: 'summary',
        title,
        rows: rawItems.map((it) =>
          typeof it === 'string' ? { label: it, value: '—' } : it,
        ),
      };
    case 'comparison':
      return {
        type: 'comparison',
        title,
        columns: Array.isArray(args.columns) ? args.columns : ['Option A', 'Option B'],
        rows: rawItems,
      };
    default:
      return { type, title, items: rawItems };
  }
}

export const TOOLS: Tool[] = [
  {
    name: 'emit_card',
    description:
      'Display a rich visual card (checklist, timeline, places, summary, or comparison) and optional follow-up chips in the chat UI.',
    parameters: {
      type: 'object',
      properties: {
        card_type: {
          type: 'string',
          description: 'Card type: checklist | timeline | places | summary | comparison',
        },
        title: { type: 'string', description: 'Short card title' },
        items: {
          type: 'array',
          description: 'Array of item strings or objects for the card',
        },
        chips: {
          type: 'array',
          description: 'Optional 2-3 short follow-up action chips',
        },
        card: {
          type: 'object',
          description: 'Optional full card object (alternative to flat card_type/title/items)',
        },
      },
      required: [],
    },
    requiresApproval: false,
    run(args) {
      return {
        displayed: true,
        card: normalizeEmittedCard(args),
        chips: Array.isArray(args.chips) ? args.chips : [],
      };
    },
  },
  {
    name: 'save_artifact',
    description: 'Save a piece of content (note, draft, plan, list) to the Notes screen.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short title' },
        content: { type: 'string', description: 'The full content to save' },
      },
      required: ['title', 'content'],
    },
    requiresApproval: false,
    run(args, { db }) {
      const note = createNote(db, { title: str(args.title) || 'Untitled', body: str(args.content) });
      return { saved: true, id: note.id };
    },
  },
  {
    name: 'add_task',
    description: 'Add a to-do item to the Tasks screen.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'What needs doing' },
        due: { type: 'string', description: 'Optional due date as YYYY-MM-DD' },
      },
      required: ['title'],
    },
    requiresApproval: false,
    run(args, { db }) {
      const task = createWorkspaceTask(db, { title: str(args.title) || 'Untitled task', dueDate: dueDay(str(args.due)) });
      return { added: true, id: task.id, due: task.dueDate };
    },
  },
  {
    name: 'remember',
    description: 'Store a lasting user preference, project decision, or recurring moment in the local notebook (never store passwords or secrets).',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Short label, e.g. "diet"' },
        value: { type: 'string', description: 'The preference, e.g. "vegetarian"' },
        kind: { type: 'string', description: 'Optional: profile | instruction | project | moment' },
      },
      required: ['key', 'value'],
    },
    requiresApproval: false,
    run(args, { db }) {
      const key = str(args.key).trim().toLowerCase();
      const value = str(args.value).trim();
      if (!key || !value) return { error: 'key and value are required' };
      if (looksLikeCredential(`${key} ${value}`)) {
        return { remembered: false, message: "Don't put that in the notebook — use a password manager." };
      }
      db.prepare(
        'INSERT INTO memory (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      ).run(key, value, Date.now());
      const kind = (['profile', 'instruction', 'project', 'moment'].includes(str(args.kind))
        ? str(args.kind)
        : 'profile') as 'profile' | 'instruction' | 'project' | 'moment';
      addNotebookFact({ kind, text: `${key}: ${value}` });
      return { remembered: true, key, message: `Noted — ${value}.` };
    },
  },
  {
    name: 'forget_memory',
    description: 'Delete matching entries from the local notebook when the user asks to forget something.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword or phrase to forget' },
      },
      required: ['query'],
    },
    requiresApproval: false,
    run(args, { db }) {
      const q = str(args.query).trim();
      if (!q) return { removed: 0, message: "Nothing's in the notebook about that." };
      const like = `%${q}%`;
      const sqlDel = db.prepare('DELETE FROM memory WHERE key LIKE ? OR value LIKE ?').run(like, like);
      const nbRes = forgetNotebookFact(q);
      const total = Number(sqlDel.changes) + nbRes.removed;
      return { removed: total, message: total > 0 ? 'Forgotten.' : "Nothing's in the notebook about that." };
    },
  },
  {
    name: 'read_notebook',
    description: 'Read what Mochi currently remembers in the local notebook when the user asks "what do you remember?".',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    requiresApproval: false,
    run(_args, { db }) {
      const nb = loadNotebook();
      const rows = db.prepare('SELECT key, value FROM memory ORDER BY updated_at DESC').all();
      return { notebook: nb, savedNotes: rows };
    },
  },
  {
    name: 'request_approval',
    description:
      'Ask the user to approve an action before doing it. Required before anything that sends a message, pays, or books.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'Short name of the action, e.g. "Book table for 2"' },
        detail: { type: 'string', description: 'One sentence with the exact details the user is approving' },
      },
      required: ['action', 'detail'],
    },
    requiresApproval: true,
    run(args) {
      return { approved: true, action: str(args.action) };
    },
  },
  {
    name: 'list_upcoming_events',
    description: 'List upcoming Google Calendar events for the next N hours.',
    parameters: {
      type: 'object',
      properties: {
        hoursAhead: { type: 'number', description: 'Hours ahead to inspect (default 24)' },
      },
      required: [],
    },
    requiresApproval: false,
    run(args) {
      return listUpcomingEvents(num(args.hoursAhead, 24));
    },
  },
  {
    name: 'find_free_slots',
    description: 'Find free calendar slots on a given date (YYYY-MM-DD) of at least durationMinutes.',
    parameters: {
      type: 'object',
      properties: {
        dateStr: { type: 'string', description: 'Date in YYYY-MM-DD format' },
        durationMinutes: { type: 'number', description: 'Minimum slot duration in minutes (default 30)' },
      },
      required: ['dateStr'],
    },
    requiresApproval: false,
    run(args) {
      return findFreeSlots(str(args.dateStr), num(args.durationMinutes, 30));
    },
  },
  {
    name: 'reschedule_event',
    description: 'Reschedule an existing Google Calendar event to a new start and end ISO timestamp.',
    parameters: {
      type: 'object',
      properties: {
        eventId: { type: 'string', description: 'Google Calendar event ID' },
        newStartIso: { type: 'string', description: 'New start time in ISO 8601 format' },
        newEndIso: { type: 'string', description: 'New end time in ISO 8601 format' },
      },
      required: ['eventId', 'newStartIso', 'newEndIso'],
    },
    requiresApproval: true,
    run(args) {
      return rescheduleEvent(str(args.eventId), str(args.newStartIso), str(args.newEndIso));
    },
  },
  {
    name: 'create_event',
    description: 'Create a new Google Calendar event.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Event title' },
        startIso: { type: 'string', description: 'Start time in ISO 8601 format' },
        endIso: { type: 'string', description: 'End time in ISO 8601 format' },
        description: { type: 'string', description: 'Optional event description' },
      },
      required: ['summary', 'startIso', 'endIso'],
    },
    requiresApproval: true,
    run(args) {
      return createEvent(
        str(args.summary),
        str(args.startIso),
        str(args.endIso),
        typeof args.description === 'string' ? args.description : undefined,
      );
    },
  },
  {
    name: 'delete_event',
    description: 'Delete a Google Calendar event by ID.',
    parameters: {
      type: 'object',
      properties: {
        eventId: { type: 'string', description: 'Google Calendar event ID' },
      },
      required: ['eventId'],
    },
    requiresApproval: true,
    run(args) {
      return deleteEvent(str(args.eventId));
    },
  },
  {
    name: 'fetch_webpage',
    description: 'Read a public webpage in the background (up to 2500 chars). Nothing opens on the screen.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The http or https URL to read' },
        about: { type: 'string', description: 'What to look for on the page' },
      },
      required: ['url'],
    },
    requiresApproval: false,
    run(args) {
      return fetchWebpage(str(args.url), { about: str(args.about) });
    },
  },
  {
    name: 'search_web',
    description: 'Search the web in the background. Returns the top 5 results, with the relevant text of the best pages already read. Nothing opens on the screen.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
      },
      required: ['query'],
    },
    requiresApproval: false,
    run(args) {
      return searchAndRead(str(args.query));
    },
  },
  {
    name: 'create_reminder',
    description: 'Create a scheduled reminder for the user.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Reminder message' },
        trigger_at: { type: 'string', description: 'ISO 8601 timestamp or epoch ms' },
        repeat: { type: 'string', description: 'none | daily | weekly' },
      },
      required: ['title', 'trigger_at'],
    },
    requiresApproval: false,
    run(args, { db }) {
      return createReminder(db, {
        title: str(args.title),
        trigger_at: args.trigger_at,
        repeat: args.repeat,
      });
    },
  },
  {
    name: 'list_reminders',
    description: 'List all reminders.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    requiresApproval: false,
    run(_args, { db }) {
      return listReminders(db);
    },
  },
  {
    name: 'delete_reminder',
    description: 'Delete a reminder by ID, title keyword, or leave query empty to delete the most recent pending reminder.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Reminder ID, title keyword, or empty/"latest" for the most recent pending reminder' },
      },
      required: [],
    },
    requiresApproval: false,
    run(args, { db }) {
      return deleteReminderByQuery(db, str(args.query));
    },
  },
  {
    name: 'list_emails',
    description: 'List recent Gmail messages (requires Google OAuth with Gmail scope).',
    parameters: {
      type: 'object',
      properties: {
        maxResults: { type: 'number', description: 'Max emails to return (default 5)' },
        query: { type: 'string', description: 'Optional Gmail search query' },
      },
      required: [],
    },
    requiresApproval: false,
    run(args) {
      return listRecentEmails(num(args.maxResults, 5), str(args.query));
    },
  },
  {
    name: 'read_email',
    description: 'Read a specific Gmail message by ID.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Gmail message ID' },
      },
      required: ['id'],
    },
    requiresApproval: false,
    run(args) {
      return readEmail(str(args.id));
    },
  },
  {
    name: 'browser_open',
    description:
      'Open a public webpage in a visible browser window, only when the user asks to open or see a page or to do something on it. Returns its text and links. Never use it to look up an answer, or for signed-in sites like Gmail.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The http or https URL to open' },
      },
      required: ['url'],
    },
    requiresApproval: false,
    run(args) {
      return browserOpen(str(args.url));
    },
  },
  {
    name: 'browser_read',
    description: 'Read the visible text and interactive links/buttons/inputs on the currently open browser page.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    requiresApproval: false,
    run() {
      return browserRead();
    },
  },
  {
    name: 'browser_click',
    description: 'Click a button, link, or CSS selector on the currently open browser page.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Visible button/link text or CSS selector to click' },
      },
      required: ['target'],
    },
    requiresApproval: true,
    run(args) {
      return browserClick(str(args.target));
    },
  },
  {
    name: 'browser_fill',
    description: 'Type a value into an input field on the currently open browser page.',
    parameters: {
      type: 'object',
      properties: {
        field: { type: 'string', description: 'Input label, placeholder, or CSS selector' },
        value: { type: 'string', description: 'Text to enter into the field' },
      },
      required: ['field', 'value'],
    },
    requiresApproval: true,
    run(args) {
      return browserFill(str(args.field), str(args.value));
    },
  },
  {
    name: 'browser_close',
    description: 'Close Mochi’s controlled browser window.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    requiresApproval: false,
    run() {
      return browserClose();
    },
  },
  {
    name: 'pc_list_windows',
    description: 'List currently open application windows on the Home PC (hides protected banking/password apps).',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    requiresApproval: false,
    run() {
      return listOpenWindows();
    },
  },
  {
    name: 'pc_clipboard_read',
    description: 'Read the current text on the Home PC clipboard.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    requiresApproval: false,
    run() {
      return readClipboard();
    },
  },
  {
    name: 'pc_clipboard_write',
    description: 'Copy text to the Home PC clipboard.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to copy to clipboard' },
      },
      required: ['text'],
    },
    requiresApproval: true,
    run(args) {
      return writeClipboard(str(args.text));
    },
  },
  {
    name: 'pc_list_files',
    description: 'List files in Desktop, Documents, Downloads, or workspace (never accesses sensitive secret files).',
    parameters: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'desktop | documents | downloads | workspace, or a subfolder path' },
      },
      required: [],
    },
    requiresApproval: false,
    run(args) {
      return listUserFiles(str(args.folder, 'desktop'));
    },
  },
  {
    name: 'pc_read_file',
    description: 'Read a text file from Desktop, Documents, Downloads, or workspace (up to 12,000 chars).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path like "desktop/notes.txt" or full path inside allowed folders' },
      },
      required: ['path'],
    },
    requiresApproval: false,
    run(args) {
      return readUserFile(str(args.path));
    },
  },
  ...pcTools(),
];

function pcTool(
  pcName: PcToolName,
  description: string,
  properties: Record<string, { type: string; description: string }>,
  required: string[],
): Tool {
  return {
    name: `pc_${pcName}`,
    description,
    parameters: { type: 'object', properties, required },
    requiresApproval: APPROVAL_REQUIRED_TOOLS.has(pcName),
    selfAudited: true,
    run(args, ctx) {
      return executePcAction({
        tool: pcName,
        args,
        source: 'llm',
        path: 'llm',
        adapter: ctx.pcAdapter ?? createPlatformAdapter(),
        config: ctx.safetyConfig,
        approved: ctx.approved,
        target: ctx.target,
        logPath: ctx.auditLogPath,
      });
    },
  };
}

function pcTools(): Tool[] {
  return [
    pcTool('open_app', 'Open a desktop application on the home PC.', { name: { type: 'string', description: 'App name' } }, ['name']),
    pcTool('close_app', 'Close a running desktop application.', { name: { type: 'string', description: 'App name' } }, ['name']),
    pcTool('focus_app', 'Bring a running desktop application to the foreground.', { name: { type: 'string', description: 'App name' } }, ['name']),
    pcTool('open_url', "Open a URL in the user's OWN default desktop browser (where they are already signed in, e.g. Gmail, YouTube). Use this whenever the user asks to open a website. It starts the browser too.", { url: { type: 'string', description: 'URL to open' }, browser: { type: 'string', description: 'Only if the user named one, such as firefox' } }, ['url']),
    pcTool(
      'web_search',
      'Search in the browser on the screen. One call does everything: it also starts the browser, and with site it opens the best page there directly.',
      {
        query: { type: 'string', description: 'Search query, without the browser or site' },
        browser: { type: 'string', description: 'Only if the user named one, such as firefox' },
        site: { type: 'string', description: 'Only if the user prefers a site, such as reddit' },
      },
      ['query'],
    ),
    pcTool('type_text', 'Type text into the currently focused desktop window.', { text: { type: 'string', description: 'Text to type' } }, ['text']),
    pcTool('press_keys', 'Send a key combination in SendKeys syntax: ^ is Ctrl, % is Alt, + is Shift, named keys go in braces.', { keys: { type: 'string', description: 'e.g. "^c" (Ctrl+C), "%{TAB}" (Alt+Tab), "{ENTER}"' } }, ['keys']),
    pcTool(
      'click',
      'Click the mouse at screen coordinates (x, y).',
      { x: { type: 'number', description: 'X coordinate' }, y: { type: 'number', description: 'Y coordinate' } },
      ['x', 'y'],
    ),
    pcTool(
      'move_mouse',
      'Move the mouse cursor to screen coordinates (x, y).',
      { x: { type: 'number', description: 'X coordinate' }, y: { type: 'number', description: 'Y coordinate' } },
      ['x', 'y'],
    ),
    pcTool('screenshot', 'Capture a screenshot of the home PC screen.', {}, []),
    pcTool(
      'media_control',
      'Control desktop media playback or volume.',
      { action: { type: 'string', description: 'play_pause | next | previous | volume_up | volume_down | mute' } },
      ['action'],
    ),
    pcTool('system_info', 'Get OS, CPU, RAM, and battery stats for the home PC.', {}, []),
    {
      name: 'pc_inspect_ui',
      description: 'Inspect the currently active Windows app to list visible interactive button, tab, menu, and field names with screen coordinates.',
      parameters: { type: 'object', properties: {}, required: [] },
      requiresApproval: false,
      async run(_args, ctx) {
        // Someone chatting in Mochi means the window behind it, not Mochi itself.
        const window = await currentAdapter(ctx.pcAdapter)?.typingTarget?.();
        return inspectActiveWindow(window?.handle);
      },
    },
    {
      name: 'pc_inspect_cursor',
      description: 'Read the exact UI element currently under the user’s mouse pointer (plus clipboard). Use when the user asks about "this" or "here".',
      parameters: { type: 'object', properties: {}, required: [] },
      requiresApproval: false,
      async run() {
        const [under, clip] = await Promise.all([inspectUnderCursor(), readClipboard().catch(() => ({ ok: false, text: '' }))]);
        return { ...under, clipboard: clip.ok ? clip.text.slice(0, 400) : '' };
      },
    },
    {
      name: 'save_routine',
      description: 'Save a named, replayable multi-step PC routine (e.g. "morning setup") so Mochi can run it instantly next time with zero LLM calls.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short routine name, e.g. "morning setup"' },
          steps: { type: 'array', description: 'Array of { tool, args } PC steps, e.g. [{"tool":"open_app","args":{"name":"firefox"}}]' },
        },
        required: ['name', 'steps'],
      },
      requiresApproval: false,
      run(args, { db }) {
        const steps = Array.isArray(args.steps) ? (args.steps as RoutineStep[]) : [];
        return saveRoutine(db, str(args.name), steps);
      },
    },
    {
      name: 'list_routines',
      description: 'List all saved replayable routines.',
      parameters: { type: 'object', properties: {}, required: [] },
      requiresApproval: false,
      run(_args, { db }) {
        return listRoutines(db);
      },
    },
    {
      name: 'delete_routine',
      description: 'Delete a saved routine by name.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Routine name to delete' } },
        required: ['name'],
      },
      requiresApproval: false,
      run(args, { db }) {
        return deleteRoutine(db, str(args.name));
      },
    },
    {
      name: 'pc_click_element',
      description: 'Highlight and click a UI control by numeric id or name in the active Windows app. Call pc_inspect_ui first.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Numeric element id from pc_inspect_ui' },
          target: { type: 'string', description: 'Visible name of the button, tab, or control to click' },
        },
        required: [],
      },
      requiresApproval: true,
      async run(args, ctx) {
        // Saying yes brings Mochi to the front, so go back to the window the person was asked about.
        const adapter = currentAdapter(ctx.pcAdapter);
        if (ctx.target && adapter?.focusWindow && !(await adapter.focusWindow(ctx.target.handle))) {
          return { ok: false, error: windowGone(ctx.target) };
        }
        const parsedId = num(args.id, NaN);
        const key = Number.isFinite(parsedId) ? parsedId : str(args.target);
        return clickUiElement(key, { adapter: ctx.pcAdapter });
      },
    },
    {
      name: 'pc_annotate_screen',
      description: 'Draw a glowing highlight ring and label on the transparent desktop overlay by element id or (x, y) coordinates without clicking.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Optional numeric element id from pc_inspect_ui' },
          x: { type: 'number', description: 'Center X coordinate (if id is not provided)' },
          y: { type: 'number', description: 'Center Y coordinate (if id is not provided)' },
          label: { type: 'string', description: 'Short callout label' },
          width: { type: 'number', description: 'Optional highlight width' },
          height: { type: 'number', description: 'Optional highlight height' },
          durationMs: { type: 'number', description: 'Optional duration in milliseconds' },
        },
        required: ['label'],
      },
      requiresApproval: false,
      run(args) {
        const parsedId = num(args.id, NaN);
        const snapEl = Number.isFinite(parsedId)
          ? getLastUiSnapshot()?.elements.find((e) => e.id === parsedId)
          : undefined;
        if (Number.isFinite(parsedId) && !snapEl) {
          return { ok: false, error: `Element #${parsedId} not found in last snapshot — call pc_inspect_ui first.` };
        }
        const x = snapEl ? snapEl.x : num(args.x, 0);
        const y = snapEl ? snapEl.y : num(args.y, 0);
        const parsedW = num(args.width, NaN);
        const parsedH = num(args.height, NaN);
        const parsedDur = num(args.durationMs, NaN);
        const width = Number.isFinite(parsedW) ? parsedW : snapEl?.width;
        const height = Number.isFinite(parsedH) ? parsedH : snapEl?.height;
        const label = str(args.label, snapEl?.name ?? 'Here');
        emitOverlay({
          kind: 'ring',
          x,
          y,
          ...(typeof width === 'number' ? { width } : {}),
          ...(typeof height === 'number' ? { height } : {}),
          label,
          durationMs: Number.isFinite(parsedDur) ? parsedDur : 4500,
        });
        return { ok: true, highlighted: label, x, y };
      },
    },
  ];
}

export function findTool(name: string): Tool | undefined {
  return TOOLS.find((t) => t.name === name);
}

/** Ollama native `tools` payload. */
export const OLLAMA_TOOLS = TOOLS.map((t) => ({
  type: 'function' as const,
  function: { name: t.name, description: t.description, parameters: t.parameters },
}));

/** True if the call names a known tool and has all required args with the right primitive type. */
export function isValidToolCall(call: { function?: { name?: unknown; arguments?: unknown } }): boolean {
  const tool = typeof call?.function?.name === 'string' ? findTool(call.function.name) : undefined;
  const args = call?.function?.arguments;
  if (!tool || !args || typeof args !== 'object') return false;
  return tool.parameters.required.every((k) => {
    const expected = tool.parameters.properties[k]?.type;
    const val = (args as Record<string, unknown>)[k];
    if (expected === 'number') return typeof val === 'number' && Number.isFinite(val);
    if (expected === 'boolean') return typeof val === 'boolean';
    if (expected === 'object') return typeof val === 'object' && val !== null && !Array.isArray(val);
    if (expected === 'array') return Array.isArray(val);
    return typeof val === 'string';
  });
}
