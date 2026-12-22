import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL REFERENCES threads(id),
      role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', tool_calls TEXT, tool_name TEXT, images TEXT,
      created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY, thread_id TEXT, title TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL,
      created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, thread_id TEXT, title TEXT NOT NULL, prompt TEXT, due TEXT,
      done INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'done', steps TEXT NOT NULL DEFAULT '[]',
      result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, decided_at INTEGER);
    CREATE TABLE IF NOT EXISTS memory (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS proactive_feed (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      say TEXT NOT NULL,
      cards_json TEXT NOT NULL DEFAULT '[]',
      action_id TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      trigger_at INTEGER NOT NULL,
      repeat TEXT NOT NULL DEFAULT 'none',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS goals (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      steps_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS routines (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      steps_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'note',
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS workspace_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      priority TEXT NOT NULL DEFAULT 'med',
      due_date TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id, id);
    CREATE INDEX IF NOT EXISTS proactive_feed_created ON proactive_feed(created_at DESC);
  `);
  const taskCols = new Set(
    (db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!taskCols.has('prompt')) db.exec('ALTER TABLE tasks ADD COLUMN prompt TEXT');
  if (!taskCols.has('status')) db.exec("ALTER TABLE tasks ADD COLUMN status TEXT NOT NULL DEFAULT 'done'");
  if (!taskCols.has('steps')) db.exec("ALTER TABLE tasks ADD COLUMN steps TEXT NOT NULL DEFAULT '[]'");
  if (!taskCols.has('result')) db.exec('ALTER TABLE tasks ADD COLUMN result TEXT');
  if (!taskCols.has('updated_at')) db.exec('ALTER TABLE tasks ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0');
  return db;
}

export interface StoredMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
  images?: string[];
}

export interface ToolCall {
  function: { name: string; arguments: Record<string, unknown> };
}

export function addMessage(db: Db, threadId: string, m: StoredMessage): void {
  const now = Date.now();
  db.prepare(
    'INSERT INTO messages (thread_id, role, content, tool_calls, tool_name, images, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(
    threadId,
    m.role,
    m.content,
    m.tool_calls ? JSON.stringify(m.tool_calls) : null,
    m.tool_name ?? null,
    m.images?.length ? JSON.stringify(m.images) : null,
    now,
  );
  db.prepare('UPDATE threads SET updated_at = ? WHERE id = ?').run(now, threadId);
}

export function getMessages(db: Db, threadId: string): StoredMessage[] {
  const rows = db
    .prepare('SELECT role, content, tool_calls, tool_name, images FROM messages WHERE thread_id = ? ORDER BY id')
    .all(threadId) as Array<Record<string, string | null>>;
  return rows.map((r) => ({
    role: r.role as StoredMessage['role'],
    content: r.content ?? '',
    ...(r.tool_calls ? { tool_calls: JSON.parse(r.tool_calls) } : {}),
    ...(r.tool_name ? { tool_name: r.tool_name } : {}),
    ...(r.images ? { images: JSON.parse(r.images) } : {}),
  }));
}

export function ensureThread(db: Db, threadId: string | undefined, title: string): string {
  if (threadId && db.prepare('SELECT 1 FROM threads WHERE id = ?').get(threadId)) return threadId;
  const id = threadId || crypto.randomUUID();
  const now = Date.now();
  db.prepare('INSERT INTO threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(
    id,
    title.slice(0, 60) || 'New chat',
    now,
    now,
  );
  return id;
}

export function getMemory(db: Db): string[] {
  const rows = db.prepare('SELECT key, value FROM memory ORDER BY key').all() as Array<{ key: string; value: string }>;
  return rows.map((r) => `${r.key}: ${r.value}`);
}
