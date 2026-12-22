import { HttpError } from './agent.ts';
import type { Db } from './db.ts';

export interface GoalStep {
  text: string;
  done: boolean;
}

export interface GoalRecord {
  id: string;
  title: string;
  status: 'active' | 'done';
  steps: GoalStep[];
  created_at: number;
  updated_at: number;
}

interface GoalRow {
  id: string;
  title: string;
  status: string;
  steps_json: string;
  created_at: number;
  updated_at: number;
}

function toRecord(r: GoalRow): GoalRecord {
  return {
    id: r.id,
    title: r.title,
    status: r.status === 'done' ? 'done' : 'active',
    steps: JSON.parse(r.steps_json || '[]') as GoalStep[],
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export function listGoals(db: Db): GoalRecord[] {
  const rows = db.prepare('SELECT * FROM goals ORDER BY updated_at DESC').all() as unknown as GoalRow[];
  return rows.map(toRecord);
}

export function createGoal(db: Db, title: string, stepsInput: string[]): GoalRecord {
  const cleanTitle = title.trim();
  if (!cleanTitle) throw new HttpError(400, 'title is required');
  const steps: GoalStep[] = stepsInput
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter(Boolean)
    .map((text) => ({ text, done: false }));
  if (steps.length === 0) throw new HttpError(400, 'steps must be a non-empty array of strings');

  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare('INSERT INTO goals (id, title, status, steps_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    cleanTitle,
    'active',
    JSON.stringify(steps),
    now,
    now,
  );
  return { id, title: cleanTitle, status: 'active', steps, created_at: now, updated_at: now };
}

export function updateGoalStep(db: Db, goalId: string, stepIndex: number, done: boolean): GoalRecord {
  const row = db.prepare('SELECT * FROM goals WHERE id = ?').get(goalId) as unknown as GoalRow | undefined;
  if (!row) throw new HttpError(404, 'goal not found');
  const goal = toRecord(row);
  if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= goal.steps.length) {
    throw new HttpError(400, 'invalid step index');
  }
  goal.steps[stepIndex] = { ...goal.steps[stepIndex], done };
  const status: 'active' | 'done' = goal.steps.every((s) => s.done) ? 'done' : 'active';
  const now = Date.now();
  db.prepare('UPDATE goals SET status = ?, steps_json = ?, updated_at = ? WHERE id = ?').run(
    status,
    JSON.stringify(goal.steps),
    now,
    goalId,
  );
  return { ...goal, status, updated_at: now };
}

export function deleteGoal(db: Db, goalId: string): void {
  const res = db.prepare('DELETE FROM goals WHERE id = ?').run(goalId);
  if (res.changes === 0) throw new HttpError(404, 'goal not found');
}
