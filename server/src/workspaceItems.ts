import type { Db } from './db.ts';

export type NoteKind = 'note' | 'idea';
export type TaskPriority = 'low' | 'med' | 'high';

export interface NoteItem {
  id: string;
  kind: NoteKind;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceTask {
  id: string;
  title: string;
  done: boolean;
  priority: TaskPriority;
  dueDate: string | null;
  createdAt: number;
  updatedAt: number;
}

interface RawNoteRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  tags_json: string;
  pinned: number;
  created_at: number;
  updated_at: number;
}

interface RawTaskRow {
  id: string;
  title: string;
  done: number;
  priority: string;
  due_date: string | null;
  created_at: number;
  updated_at: number;
}

function mapNote(row: RawNoteRow): NoteItem {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags_json);
    if (Array.isArray(parsed)) tags = parsed.map((t) => String(t).trim()).filter(Boolean);
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    kind: row.kind === 'idea' ? 'idea' : 'note',
    title: row.title,
    body: row.body,
    tags,
    pinned: Boolean(row.pinned),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTask(row: RawTaskRow): WorkspaceTask {
  const priority: TaskPriority =
    row.priority === 'high' || row.priority === 'low' ? row.priority : 'med';
  return {
    id: row.id,
    title: row.title,
    done: Boolean(row.done),
    priority,
    dueDate: row.due_date ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listNotes(db: Db, kind?: NoteKind): NoteItem[] {
  const rows = kind
    ? (db
        .prepare('SELECT * FROM notes WHERE kind = ? ORDER BY pinned DESC, updated_at DESC')
        .all(kind) as unknown as RawNoteRow[])
    : (db
        .prepare('SELECT * FROM notes ORDER BY pinned DESC, updated_at DESC')
        .all() as unknown as RawNoteRow[]);
  return rows.map(mapNote);
}

export function getNote(db: Db, id: string): NoteItem | null {
  const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as unknown as RawNoteRow | undefined;
  return row ? mapNote(row) : null;
}

export function createNote(
  db: Db,
  input: { kind?: NoteKind; title: string; body?: string; tags?: string[]; pinned?: boolean },
): NoteItem {
  const title = input.title.trim();
  if (!title) throw new Error('Note title is required.');
  const now = Date.now();
  const id = crypto.randomUUID();
  const kind: NoteKind = input.kind === 'idea' ? 'idea' : 'note';
  const body = (input.body ?? '').trim();
  const tags = Array.isArray(input.tags)
    ? input.tags.map((t) => t.trim()).filter(Boolean).slice(0, 12)
    : [];
  const pinned = input.pinned ? 1 : 0;
  db.prepare(
    `INSERT INTO notes (id, kind, title, body, tags_json, pinned, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, kind, title, body, JSON.stringify(tags), pinned, now, now);
  return getNote(db, id)!;
}

export function updateNote(
  db: Db,
  id: string,
  patch: { kind?: NoteKind; title?: string; body?: string; tags?: string[]; pinned?: boolean },
): NoteItem | null {
  const existing = getNote(db, id);
  if (!existing) return null;
  const nextKind: NoteKind = patch.kind === 'idea' || patch.kind === 'note' ? patch.kind : existing.kind;
  const nextTitle = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
  const nextBody = patch.body !== undefined ? patch.body.trim() : existing.body;
  const nextTags =
    patch.tags !== undefined
      ? patch.tags.map((t) => t.trim()).filter(Boolean).slice(0, 12)
      : existing.tags;
  const nextPinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned ? 1 : 0;
  const now = Date.now();
  db.prepare(
    `UPDATE notes SET kind = ?, title = ?, body = ?, tags_json = ?, pinned = ?, updated_at = ? WHERE id = ?`,
  ).run(nextKind, nextTitle, nextBody, JSON.stringify(nextTags), nextPinned, now, id);
  return getNote(db, id);
}

export function deleteNote(db: Db, id: string): boolean {
  const res = db.prepare('DELETE FROM notes WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function listWorkspaceTasks(db: Db): WorkspaceTask[] {
  const rows = db
    .prepare('SELECT * FROM workspace_tasks ORDER BY done ASC, updated_at DESC')
    .all() as unknown as RawTaskRow[];
  return rows.map(mapTask);
}

export function getWorkspaceTask(db: Db, id: string): WorkspaceTask | null {
  const row = db.prepare('SELECT * FROM workspace_tasks WHERE id = ?').get(id) as unknown as RawTaskRow | undefined;
  return row ? mapTask(row) : null;
}

export function createWorkspaceTask(
  db: Db,
  input: { title: string; priority?: TaskPriority; dueDate?: string | null; done?: boolean },
): WorkspaceTask {
  const title = input.title.trim();
  if (!title) throw new Error('Task title is required.');
  const now = Date.now();
  const id = crypto.randomUUID();
  const priority: TaskPriority =
    input.priority === 'high' || input.priority === 'low' ? input.priority : 'med';
  const dueDate = input.dueDate ? input.dueDate.trim() || null : null;
  const done = input.done ? 1 : 0;
  db.prepare(
    `INSERT INTO workspace_tasks (id, title, done, priority, due_date, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, title, done, priority, dueDate, now, now);
  return getWorkspaceTask(db, id)!;
}

export function updateWorkspaceTask(
  db: Db,
  id: string,
  patch: { title?: string; done?: boolean; priority?: TaskPriority; dueDate?: string | null },
): WorkspaceTask | null {
  const existing = getWorkspaceTask(db, id);
  if (!existing) return null;
  const nextTitle = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
  const nextDone = patch.done !== undefined ? (patch.done ? 1 : 0) : existing.done ? 1 : 0;
  const nextPriority: TaskPriority =
    patch.priority === 'high' || patch.priority === 'low' || patch.priority === 'med'
      ? patch.priority
      : existing.priority;
  const nextDue = patch.dueDate !== undefined ? (patch.dueDate?.trim() || null) : existing.dueDate;
  const now = Date.now();
  db.prepare(
    `UPDATE workspace_tasks SET title = ?, done = ?, priority = ?, due_date = ?, updated_at = ? WHERE id = ?`,
  ).run(nextTitle, nextDone, nextPriority, nextDue, now, id);
  return getWorkspaceTask(db, id);
}

export function deleteWorkspaceTask(db: Db, id: string): boolean {
  const res = db.prepare('DELETE FROM workspace_tasks WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function promoteNoteToTask(db: Db, noteId: string): WorkspaceTask | null {
  const note = getNote(db, noteId);
  if (!note) return null;
  return createWorkspaceTask(db, {
    title: note.title,
    priority: note.kind === 'idea' ? 'med' : 'med',
  });
}
