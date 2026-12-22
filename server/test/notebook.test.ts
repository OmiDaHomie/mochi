import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { systemPrompt } from '../src/agent.ts';
import { openDb } from '../src/db.ts';
import {
  addNotebookFact,
  buildMemoryBlock,
  defaultNotebook,
  forgetNotebookFact,
  loadNotebook,
  looksLikeCredential,
  saveNotebook,
  tidyNotebook,
} from '../src/notebook.ts';

describe('Mochi v3 personality & notebook memory system', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('writes facts, creates a rolling .bak.json backup, and forgets matching facts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mochi-nb-'));
    dirs.push(dir);
    const nbPath = join(dir, 'mochi-memory.json');

    const r1 = addNotebookFact({ kind: 'profile', text: 'prefers short answers' }, nbPath);
    expect(r1).toEqual({ written: true, message: 'Noted — prefers short answers.' });

    const r2 = addNotebookFact({ kind: 'moment', text: 'Running joke: one cup of tea', lasting: true }, nbPath);
    expect(r2.written).toBe(true);
    expect(existsSync(join(dir, 'mochi-memory.bak.json'))).toBe(true);

    const block = buildMemoryBlock(loadNotebook(nbPath), 'tea');
    expect(block).toContain('<memory_block>');
    expect(block).toContain('prefers short answers');
    expect(block).toContain('one cup of tea');

    const f = forgetNotebookFact('tea', nbPath);
    expect(f).toEqual({ removed: 1, message: 'Forgotten.' });
    expect(buildMemoryBlock(loadNotebook(nbPath))).not.toContain('one cup of tea');
  });

  it('refuses to store credentials or secrets in the notebook', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mochi-cred-'));
    dirs.push(dir);
    const nbPath = join(dir, 'mochi-memory.json');

    expect(looksLikeCredential('my password is hunter2')).toBe(true);
    expect(looksLikeCredential('sk-1234567890abcdefghij')).toBe(true);
    const res = addNotebookFact({ kind: 'profile', text: 'my wifi password is 1234' }, nbPath);
    expect(res.written).toBe(false);
    expect(res.message).toMatch(/password manager/i);
  });

  it('expires non-lasting moments after 45 days and archives idle projects after 30 days', () => {
    const nb = defaultNotebook();
    nb.moments.push(
      { id: 'm1', text: 'Old temp note', when: '2026-01-01', lasting: false },
      { id: 'm2', text: 'Lasting tea joke', when: '2026-01-01', lasting: true },
    );
    nb.projects.push({ id: 'p1', name: 'Old project', status: 'idle', updated: '2026-01-01', archived: false });

    const tidied = tidyNotebook(nb, new Date('2026-12-17'));
    expect(tidied.moments.map((m) => m.id)).toEqual(['m2']);
    expect(tidied.projects[0].archived).toBe(true);
  });

  it('injects the Mochi v3 personality prompt rules into systemPrompt()', () => {
    const db = openDb(':memory:');
    const prompt = systemPrompt(db);
    expect(prompt).toContain('warm, direct, and a little dry');
    expect(prompt).toContain('Zero emoji ever');
    expect(prompt).toContain('keep everything home');
  });
});
