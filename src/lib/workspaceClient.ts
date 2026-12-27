export type WorkspaceNoteKind = 'note' | 'idea';
export type WorkspaceTaskPriority = 'low' | 'med' | 'high';

export interface WorkspaceNote {
  id: string;
  kind: WorkspaceNoteKind;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceTaskItem {
  id: string;
  title: string;
  done: boolean;
  priority: WorkspaceTaskPriority;
  dueDate: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SavedRoutineItem {
  id: string;
  name: string;
  steps: Array<{ tool: string; args: Record<string, unknown> }>;
  created_at: number;
  updated_at: number;
}

export interface Reminder {
  id: string;
  title: string;
  trigger_at: number;
  repeat: 'none' | 'daily' | 'weekly';
  status: 'pending' | 'done';
}

function baseHeaders(token: string): HeadersInit {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return h;
}

function normUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${path}`;
}

export async function apiListReminders(base: string, token: string): Promise<Reminder[]> {
  const res = await fetch(normUrl(base, '/reminders'), { headers: baseHeaders(token) });
  if (!res.ok) throw new Error(`Failed to load reminders (${res.status})`);
  return (await res.json()) as Reminder[];
}

export async function apiDeleteReminder(base: string, token: string, id: string): Promise<void> {
  const res = await fetch(normUrl(base, `/reminders/${encodeURIComponent(id)}`), { method: 'DELETE', headers: baseHeaders(token) });
  if (!res.ok) throw new Error(`Failed to delete the reminder (${res.status})`);
}

export async function apiListNotes(base: string, token: string): Promise<WorkspaceNote[]> {
  const res = await fetch(normUrl(base, '/notes'), { headers: baseHeaders(token) });
  if (!res.ok) throw new Error(`Failed to load notes (${res.status})`);
  const data = (await res.json()) as { notes?: WorkspaceNote[] };
  return Array.isArray(data.notes) ? data.notes : [];
}

export async function apiCreateNote(
  base: string,
  token: string,
  input: { kind: WorkspaceNoteKind; title: string; body: string; tags: string[]; pinned?: boolean },
): Promise<WorkspaceNote> {
  const res = await fetch(normUrl(base, '/notes'), {
    method: 'POST',
    headers: baseHeaders(token),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`Failed to create note (${res.status})`);
  const data = (await res.json()) as { note: WorkspaceNote };
  return data.note;
}

export async function apiUpdateNote(
  base: string,
  token: string,
  id: string,
  patch: Partial<Pick<WorkspaceNote, 'kind' | 'title' | 'body' | 'tags' | 'pinned'>>,
): Promise<WorkspaceNote> {
  const res = await fetch(normUrl(base, `/notes/${encodeURIComponent(id)}`), {
    method: 'PATCH',
    headers: baseHeaders(token),
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`Failed to update note (${res.status})`);
  const data = (await res.json()) as { note: WorkspaceNote };
  return data.note;
}

export async function apiDeleteNote(base: string, token: string, id: string): Promise<void> {
  const res = await fetch(normUrl(base, `/notes/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    headers: baseHeaders(token),
  });
  if (!res.ok) throw new Error(`Failed to delete note (${res.status})`);
}

export async function apiPromoteNote(base: string, token: string, id: string): Promise<WorkspaceTaskItem> {
  const res = await fetch(normUrl(base, `/notes/${encodeURIComponent(id)}/promote`), {
    method: 'POST',
    headers: baseHeaders(token),
    body: '{}',
  });
  if (!res.ok) throw new Error(`Failed to promote note (${res.status})`);
  const data = (await res.json()) as { task: WorkspaceTaskItem };
  return data.task;
}

export async function apiListWorkspaceTasks(base: string, token: string): Promise<WorkspaceTaskItem[]> {
  const res = await fetch(normUrl(base, '/workspace/tasks'), { headers: baseHeaders(token) });
  if (!res.ok) throw new Error(`Failed to load tasks (${res.status})`);
  const data = (await res.json()) as { tasks?: WorkspaceTaskItem[] };
  return Array.isArray(data.tasks) ? data.tasks : [];
}

export async function apiCreateWorkspaceTask(
  base: string,
  token: string,
  input: { title: string; priority?: WorkspaceTaskPriority; dueDate?: string | null },
): Promise<WorkspaceTaskItem> {
  const res = await fetch(normUrl(base, '/workspace/tasks'), {
    method: 'POST',
    headers: baseHeaders(token),
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`Failed to create task (${res.status})`);
  const data = (await res.json()) as { task: WorkspaceTaskItem };
  return data.task;
}

export async function apiUpdateWorkspaceTask(
  base: string,
  token: string,
  id: string,
  patch: Partial<Pick<WorkspaceTaskItem, 'title' | 'done' | 'priority' | 'dueDate'>>,
): Promise<WorkspaceTaskItem> {
  const res = await fetch(normUrl(base, `/workspace/tasks/${encodeURIComponent(id)}`), {
    method: 'PATCH',
    headers: baseHeaders(token),
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`Failed to update task (${res.status})`);
  const data = (await res.json()) as { task: WorkspaceTaskItem };
  return data.task;
}

export async function apiDeleteWorkspaceTask(base: string, token: string, id: string): Promise<void> {
  const res = await fetch(normUrl(base, `/workspace/tasks/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    headers: baseHeaders(token),
  });
  if (!res.ok) throw new Error(`Failed to delete task (${res.status})`);
}

export async function apiListRoutines(base: string, token: string): Promise<SavedRoutineItem[]> {
  const res = await fetch(normUrl(base, '/routines'), { headers: baseHeaders(token) });
  if (!res.ok) throw new Error(`Failed to load routines (${res.status})`);
  const data = (await res.json()) as { routines?: SavedRoutineItem[] };
  return Array.isArray(data.routines) ? data.routines : [];
}

export async function apiDeleteRoutine(base: string, token: string, name: string): Promise<void> {
  await fetch(normUrl(base, `/routines/${encodeURIComponent(name)}`), {
    method: 'DELETE',
    headers: baseHeaders(token),
  });
}

export async function apiRunRoutine(base: string, token: string, name: string): Promise<{ ok: boolean; message: string }> {
  const res = await fetch(normUrl(base, `/routines/${encodeURIComponent(name)}/run`), {
    method: 'POST',
    headers: baseHeaders(token),
    body: '{}',
  });
  return (await res.json().catch(() => ({ ok: false, message: 'Run failed.' }))) as {
    ok: boolean;
    message: string;
  };
}
