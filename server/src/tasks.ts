import type { TaskProgressStep } from '../../src/lib/cardProtocol.ts';
import { HttpError, resumeApproval, runChat, type AgentDeps, type AgentResult, type Emit, type LoopHooks } from './agent.ts';
import { ensureThread, type Db } from './db.ts';

export type TaskStatus = 'running' | 'paused' | 'done' | 'cancelled';

export interface TaskRecord {
  id: string;
  thread_id: string | null;
  title: string;
  prompt: string | null;
  due: string | null;
  done: boolean;
  status: TaskStatus;
  steps: TaskProgressStep[];
  result: string | null;
  created_at: number;
  updated_at: number;
}

interface TaskRow {
  id: string;
  thread_id: string | null;
  title: string;
  prompt: string | null;
  due: string | null;
  done: number;
  status: string;
  steps: string;
  result: string | null;
  created_at: number;
  updated_at: number;
}

function toRecord(r: TaskRow): TaskRecord {
  return {
    id: r.id,
    thread_id: r.thread_id,
    title: r.title,
    prompt: r.prompt,
    due: r.due,
    done: Boolean(r.done),
    status: (r.status || 'done') as TaskStatus,
    steps: JSON.parse(r.steps || '[]') as TaskProgressStep[],
    result: r.result,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export function listTasks(db: Db): TaskRecord[] {
  const rows = db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all() as unknown as TaskRow[];
  return rows.map(toRecord);
}

export function getTask(db: Db, id: string): TaskRecord | null {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as TaskRow | undefined;
  return row ? toRecord(row) : null;
}

export function cancelTask(db: Db, id: string): TaskRecord {
  const row = getTask(db, id);
  if (!row) throw new HttpError(404, 'task not found');
  if (row.status === 'done' || row.status === 'cancelled') throw new HttpError(409, `task already ${row.status}`);
  const steps = row.steps.map((s) => (s.status === 'running' ? { ...s, status: 'pending' as const } : s));
  const now = Date.now();
  db.prepare('UPDATE tasks SET status = ?, steps = ?, updated_at = ? WHERE id = ?').run(
    'cancelled',
    JSON.stringify(steps),
    now,
    id,
  );
  return getTask(db, id)!;
}

function taskHooks(db: Db, taskId: string): LoopHooks {
  const pushStep = (text: string, status: TaskProgressStep['status']) => {
    const task = getTask(db, taskId);
    if (!task || task.status === 'cancelled') return;
    const steps = task.steps.map((s) => (s.status === 'running' ? { ...s, status: 'done' as const } : s));
    steps.push({ text, status });
    db.prepare('UPDATE tasks SET steps = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(steps), Date.now(), taskId);
  };
  return {
    isCancelled: () => getTask(db, taskId)?.status === 'cancelled',
    onTool: (name) => pushStep(`Running ${name}`, 'running'),
  };
}

function applyTaskResult(db: Db, taskId: string, result: AgentResult) {
  const task = getTask(db, taskId);
  if (!task || task.status === 'cancelled') return;
  const now = Date.now();
  if (result.status === 'paused') {
    const steps = task.steps.map((s) => (s.status === 'running' ? { ...s, status: 'done' as const } : s));
    steps.push({ text: 'Waiting for approval', status: 'running' });
    db.prepare('UPDATE tasks SET status = ?, steps = ?, updated_at = ? WHERE id = ?').run(
      'paused',
      JSON.stringify(steps),
      now,
      taskId,
    );
  } else if (result.status === 'complete') {
    const steps = task.steps.map((s) => (s.status === 'running' ? { ...s, status: 'done' as const } : s));
    db.prepare('UPDATE tasks SET status = ?, done = 1, steps = ?, result = ?, updated_at = ? WHERE id = ?').run(
      'done',
      JSON.stringify(steps),
      result.reply.say,
      now,
      taskId,
    );
  }
}

export function startBackgroundTask(deps: AgentDeps, title: string, prompt: string): TaskRecord {
  const id = crypto.randomUUID();
  const threadId = ensureThread(deps.db, undefined, title);
  const now = Date.now();
  const steps: TaskProgressStep[] = [{ text: 'Thinking', status: 'running' }];
  deps.db
    .prepare(
      'INSERT INTO tasks (id, thread_id, title, prompt, done, status, steps, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)',
    )
    .run(id, threadId, title, prompt, 'running', JSON.stringify(steps), now, now);

  void (async () => {
    try {
      const result = await runChat(deps, { threadId, text: prompt }, () => {}, taskHooks(deps.db, id));
      applyTaskResult(deps.db, id, result);
    } catch (e) {
      const task = getTask(deps.db, id);
      if (task && task.status !== 'cancelled') {
        const stepsDone = task.steps.map((s) => (s.status === 'running' ? { ...s, status: 'pending' as const } : s));
        deps.db
          .prepare('UPDATE tasks SET status = ?, steps = ?, result = ?, updated_at = ? WHERE id = ?')
          .run('done', JSON.stringify(stepsDone), JSON.stringify({ error: (e as Error).message }), Date.now(), id);
      }
    }
  })();

  return getTask(deps.db, id)!;
}

export async function resumeApprovalAndSyncTask(
  deps: AgentDeps,
  approvalId: string,
  approve: boolean,
  emit: Emit,
): Promise<AgentResult> {
  const approval = deps.db.prepare('SELECT thread_id FROM approvals WHERE id = ?').get(approvalId) as
    | { thread_id: string }
    | undefined;
  const pausedTask = approval
    ? (deps.db
        .prepare("SELECT id FROM tasks WHERE thread_id = ? AND status = 'paused' ORDER BY created_at DESC LIMIT 1")
        .get(approval.thread_id) as { id: string } | undefined)
    : undefined;

  if (pausedTask) {
    deps.db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?').run('running', Date.now(), pausedTask.id);
  }
  const result = await resumeApproval(deps, approvalId, approve, emit, pausedTask ? taskHooks(deps.db, pausedTask.id) : undefined);
  if (pausedTask) applyTaskResult(deps.db, pausedTask.id, result);
  return result;
}
