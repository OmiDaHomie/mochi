import { basename, extname } from 'node:path';
import { HttpError } from './agent.ts';
import type { Db } from './db.ts';

export const MAX_DOCUMENT_BYTES = 16 * 1024;
const ALLOWED_EXTS = new Set(['.txt', '.md', '.csv', '.json']);

export interface DocumentArtifact {
  id: string;
  thread_id: string | null;
  title: string;
  kind: 'document';
  content: string;
  created_at: number;
}

export function saveUploadedDocument(db: Db, filename: string, text: string): DocumentArtifact {
  const cleanName = basename(filename.trim());
  if (!cleanName) throw new HttpError(400, 'filename is required');
  const ext = extname(cleanName).toLowerCase();
  if (!ALLOWED_EXTS.has(ext)) {
    throw new HttpError(400, `unsupported file type "${ext || '(none)'}"; allowed: .txt, .md, .csv, .json`);
  }
  if (typeof text !== 'string') throw new HttpError(400, 'text is required');
  if (Buffer.byteLength(text, 'utf8') > MAX_DOCUMENT_BYTES) {
    throw new HttpError(413, `document exceeds ${MAX_DOCUMENT_BYTES} bytes limit`);
  }

  const id = crypto.randomUUID();
  const created_at = Date.now();
  db.prepare('INSERT INTO artifacts (id, thread_id, title, kind, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    null,
    cleanName,
    'document',
    text,
    created_at,
  );
  return { id, thread_id: null, title: cleanName, kind: 'document', content: text, created_at };
}
