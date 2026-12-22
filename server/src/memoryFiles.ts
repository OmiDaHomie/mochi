import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const MEMORY_FILES = ['IDENTITY.md', 'USER.md', 'MEMORY.md'] as const;
const MAX_MEMORY_CHARS = 1500;
const DEFAULT_IDENTITY = '# Mochi\nA calm, private local assistant running on your home PC.\n';

export function estimatePromptTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function loadMemoryFiles(dir: string = resolve(import.meta.dirname, '../memory')): string {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'IDENTITY.md'), DEFAULT_IDENTITY, 'utf8');
  }

  const parts: string[] = [];
  for (const file of MEMORY_FILES) {
    const full = join(dir, file);
    if (!existsSync(full)) continue;
    const content = readFileSync(full, 'utf8').trim();
    if (content) parts.push(content);
  }

  const combined = parts.join('\n\n').trim();
  if (!combined) return '';
  return combined.length > MAX_MEMORY_CHARS ? `${combined.slice(0, MAX_MEMORY_CHARS - 3)}...` : combined;
}
