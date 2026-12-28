import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ReplyTiming } from './agent.ts';

const MAX_BYTES = 1_000_000;

/** Writes how long each reply took, one JSON line each, never what was said. Keeps one older file. */
export function createReplyLog(file: string, model: () => string) {
  return (timing: ReplyTiming): void => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) renameSync(file, `${file}.old`);
      appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), model: model(), ...timing })}\n`, 'utf8');
    } catch (e) {
      console.warn(`Could not write ${file}: ${(e as Error).message}`);
    }
  };
}
