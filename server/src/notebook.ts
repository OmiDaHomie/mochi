import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

export interface NotebookProject {
  id: string;
  name: string;
  status: string;
  next?: string;
  updated: string;
  archived?: boolean;
}

export interface NotebookMoment {
  id: string;
  text: string;
  when: string;
  lasting?: boolean;
  tags?: string[];
}

export interface MochiNotebook {
  profile: {
    preferred_response_length?: string;
    tone?: string;
    notes?: string;
  };
  instructions: string[];
  projects: NotebookProject[];
  moments: NotebookMoment[];
}

const CREDENTIAL_PATTERN =
  /\b(?:password|passwd|passcode|pin code|api[_ -]?key|secret[_ -]?key|access[_ -]?token|private[_ -]?key|credit card|cvv|ssn)\b|(?:sk-[a-z0-9]{16,}|ghp_[a-z0-9]{20,}|AIza[a-z0-9_-]{20,})/i;

export function looksLikeCredential(text: string): boolean {
  return CREDENTIAL_PATTERN.test(text);
}

export function defaultNotebook(): MochiNotebook {
  return {
    profile: {
      preferred_response_length: 'short',
      tone: 'dry-warm',
      notes: '',
    },
    instructions: [
      'Default to 2-5 sentences; compress when asked.',
      'Confirm before anything that leaves the Home PC.',
    ],
    projects: [],
    moments: [],
  };
}

export function getNotebookPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.MOCHI_NOTEBOOK_PATH || join(process.cwd(), 'mochi-memory.json');
}

function daysBetween(isoDate: string, now: Date): number {
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return 0;
  return (now.getTime() - parsed) / 86_400_000;
}

export function tidyNotebook(nb: MochiNotebook, now: Date = new Date()): MochiNotebook {
  const moments = nb.moments.filter((m) => m.lasting || daysBetween(m.when, now) <= 45);
  const projects = nb.projects.map((p) => {
    if (!p.archived && !p.next && daysBetween(p.updated, now) > 30) {
      return { ...p, archived: true };
    }
    return p;
  });
  return { ...nb, moments, projects };
}

export function loadNotebook(path: string = getNotebookPath(), now: Date = new Date()): MochiNotebook {
  if (!existsSync(path)) return defaultNotebook();
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<MochiNotebook>;
    const merged: MochiNotebook = {
      profile: { ...defaultNotebook().profile, ...(raw.profile ?? {}) },
      instructions: Array.isArray(raw.instructions) ? raw.instructions.filter((s): s is string => typeof s === 'string') : defaultNotebook().instructions,
      projects: Array.isArray(raw.projects) ? raw.projects : [],
      moments: Array.isArray(raw.moments) ? raw.moments : [],
    };
    return tidyNotebook(merged, now);
  } catch {
    return defaultNotebook();
  }
}

export function saveNotebook(nb: MochiNotebook, path: string = getNotebookPath()): void {
  mkdirSync(dirname(path), { recursive: true });
  // One rolling backup copy before rewrites (Mochi Personality v3 §7)
  if (existsSync(path)) {
    const bak = path.endsWith('.json') ? path.replace(/\.json$/, '.bak.json') : `${path}.bak`;
    try {
      copyFileSync(path, bak);
    } catch {
      // non-fatal
    }
  }
  writeFileSync(path, `${JSON.stringify(nb, null, 2)}\n`, 'utf8');
}

export function addNotebookFact(
  input: { kind: 'profile' | 'instruction' | 'project' | 'moment'; text: string; lasting?: boolean; next?: string },
  path: string = getNotebookPath(),
): { written: boolean; message: string } {
  const clean = input.text.trim();
  if (!clean) return { written: false, message: 'Nothing to note.' };
  if (looksLikeCredential(clean)) {
    return { written: false, message: "Don't put that in the notebook — use a password manager." };
  }

  const nb = loadNotebook(path);
  const today = new Date().toISOString().slice(0, 10);

  if (input.kind === 'profile') {
    const existing = nb.profile.notes ? nb.profile.notes.split('; ').filter(Boolean) : [];
    if (!existing.some((e) => e.toLowerCase() === clean.toLowerCase())) {
      existing.push(clean);
      nb.profile.notes = existing.slice(-8).join('; ');
    }
  } else if (input.kind === 'instruction') {
    if (!nb.instructions.some((i) => i.toLowerCase() === clean.toLowerCase())) {
      nb.instructions.push(clean);
    }
  } else if (input.kind === 'project') {
    const existing = nb.projects.find((p) => p.name.toLowerCase() === clean.toLowerCase());
    if (existing) {
      existing.updated = today;
      existing.archived = false;
      if (input.next) existing.next = input.next;
    } else {
      nb.projects.push({
        id: `p${nb.projects.length + 1}`,
        name: clean,
        status: 'in progress',
        ...(input.next ? { next: input.next } : {}),
        updated: today,
        archived: false,
      });
    }
  } else {
    if (!nb.moments.some((m) => m.text.toLowerCase() === clean.toLowerCase())) {
      nb.moments.push({
        id: `m${nb.moments.length + 1}`,
        text: clean,
        when: today,
        lasting: Boolean(input.lasting),
      });
    }
  }

  saveNotebook(nb, path);
  return { written: true, message: `Noted — ${clean}.` };
}

export function forgetNotebookFact(query: string, path: string = getNotebookPath()): { removed: number; message: string } {
  const q = query.trim().toLowerCase();
  if (!q) return { removed: 0, message: "Nothing's in the notebook about that." };
  const nb = loadNotebook(path);
  let removed = 0;

  if (nb.profile.notes) {
    const parts = nb.profile.notes.split('; ').filter(Boolean);
    const kept = parts.filter((p) => !p.toLowerCase().includes(q));
    removed += parts.length - kept.length;
    nb.profile.notes = kept.join('; ');
  }
  const origInst = nb.instructions.length;
  nb.instructions = nb.instructions.filter((i) => !i.toLowerCase().includes(q));
  removed += origInst - nb.instructions.length;

  const origProj = nb.projects.length;
  nb.projects = nb.projects.filter((p) => !p.name.toLowerCase().includes(q) && !(p.next ?? '').toLowerCase().includes(q));
  removed += origProj - nb.projects.length;

  const origMom = nb.moments.length;
  nb.moments = nb.moments.filter((m) => !m.text.toLowerCase().includes(q));
  removed += origMom - nb.moments.length;

  if (removed > 0) saveNotebook(nb, path);
  return {
    removed,
    message: removed > 0 ? 'Forgotten.' : "Nothing's in the notebook about that.",
  };
}

export function buildMemoryBlock(nb: MochiNotebook, userQuery = ''): string {
  const lines: string[] = [];
  const profileParts = [
    nb.profile.preferred_response_length ? `prefers ${nb.profile.preferred_response_length} answers` : '',
    nb.profile.tone ? `${nb.profile.tone} tone` : '',
    nb.profile.notes || '',
  ].filter(Boolean);
  if (profileParts.length > 0) lines.push(`Profile: ${profileParts.join('; ')}.`);
  if (nb.instructions.length > 0) lines.push(`Instructions: ${nb.instructions.join(' ')}`);

  const activeProjects = nb.projects.filter((p) => !p.archived).slice(-4);
  if (activeProjects.length > 0) {
    lines.push(
      `Projects: ${activeProjects
        .map((p) => `${p.name} — ${p.status}${p.next ? `; next: ${p.next}` : ''}`)
        .join(' | ')}`,
    );
  }

  // Newest 3 moments + up to 3 keyword-matched, capped at 6
  const newest = nb.moments.slice(-3);
  const queryWords = userQuery
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length >= 4);
  const matched =
    queryWords.length > 0
      ? nb.moments
          .filter((m) => !newest.includes(m) && queryWords.some((w) => m.text.toLowerCase().includes(w)))
          .slice(0, 3)
      : [];
  const picked = [...newest, ...matched].slice(0, 6);
  if (picked.length > 0) {
    lines.push(`Moments: ${picked.map((m) => m.text).join(' | ')}`);
  }

  if (lines.length === 0) return '';
  return `<memory_block>\n${lines.join('\n')}\n</memory_block>`;
}
