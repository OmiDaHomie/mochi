import type { Db } from './db.ts';
import type { PlatformAdapter } from './pc/platform.ts';
import { executePcAction, stripWakePrefix } from './pc/router.ts';
import type { ActionSource, PcToolName, SafetyConfig } from './pc/safety.ts';
import { createPlatformAdapter } from './pc/windows.ts';

export interface RoutineStep {
  tool: PcToolName;
  args: Record<string, unknown>;
}

export interface SavedRoutine {
  id: string;
  name: string;
  steps: RoutineStep[];
  created_at: number;
  updated_at: number;
}

function normName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function saveRoutine(db: Db, name: string, steps: RoutineStep[]): SavedRoutine {
  const cleanName = normName(name);
  if (!cleanName) throw new Error('Routine name is required.');
  if (!Array.isArray(steps) || steps.length === 0) throw new Error('At least one step is required.');
  const now = Date.now();
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO routines (id, name, steps_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET steps_json = excluded.steps_json, updated_at = excluded.updated_at`,
  ).run(id, cleanName, JSON.stringify(steps), now, now);
  return findRoutine(db, cleanName)!;
}

export function listRoutines(db: Db): SavedRoutine[] {
  const rows = db.prepare('SELECT * FROM routines ORDER BY updated_at DESC').all() as Array<{
    id: string;
    name: string;
    steps_json: string;
    created_at: number;
    updated_at: number;
  }>;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    steps: JSON.parse(r.steps_json) as RoutineStep[],
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
}

export function findRoutine(db: Db, name: string): SavedRoutine | null {
  const clean = normName(name);
  if (!clean) return null;
  const row = db.prepare('SELECT * FROM routines WHERE name = ?').get(clean) as
    | { id: string; name: string; steps_json: string; created_at: number; updated_at: number }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    steps: JSON.parse(row.steps_json) as RoutineStep[],
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function deleteRoutine(db: Db, name: string): { deleted: number; message: string } {
  const clean = normName(name);
  if (!clean) return { deleted: 0, message: 'Specify a routine name to delete.' };
  const res = db.prepare('DELETE FROM routines WHERE name = ?').run(clean);
  const deleted = Number(res.changes);
  return {
    deleted,
    message: deleted > 0 ? `Deleted routine "${clean}".` : `No routine named "${clean}".`,
  };
}

/** Matches "run morning setup", "start my poe2 routine", etc. */
export function matchRoutineTrigger(db: Db, rawInput: string): SavedRoutine | null {
  const text = stripWakePrefix(rawInput).replace(/[.?!]+$/, '').trim();
  const m = text.match(/^(?:run|start|execute|play|do)\s+(?:my\s+|the\s+)?(.+?)(?:\s+routine)?$/i);
  if (!m) return null;
  return findRoutine(db, m[1]);
}

export async function runSavedRoutine(params: {
  routine: SavedRoutine;
  source: ActionSource;
  adapter?: PlatformAdapter;
  config?: SafetyConfig;
  logPath?: string;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; status: 'executed' | 'require_approval' | 'blocked' | 'error'; message: string; durationMs: number }> {
  const started = Date.now();
  const adapter = params.adapter ?? createPlatformAdapter();
  const doneMsgs: string[] = [];

  for (const step of params.routine.steps) {
    if (params.signal?.aborted) {
      return { ok: false, status: 'error', message: `Stopped "${params.routine.name}".`, durationMs: Date.now() - started };
    }
    const res = await executePcAction({
      tool: step.tool,
      args: step.args ?? {},
      source: params.source,
      path: 'router',
      adapter,
      config: params.config,
      logPath: params.logPath,
    });
    if (res.status !== 'executed') {
      return {
        ok: false,
        status: res.status === 'killed' ? 'error' : res.status,
        message: `Routine "${params.routine.name}" paused: ${res.message}`,
        durationMs: Date.now() - started,
      };
    }
    doneMsgs.push(res.message);
  }

  return {
    ok: true,
    status: 'executed',
    message: `Ran "${params.routine.name}": ${doneMsgs.join(' ')}`,
    durationMs: Date.now() - started,
  };
}
