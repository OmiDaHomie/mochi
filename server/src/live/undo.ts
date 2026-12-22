export type UndoKind = 'file_rename' | 'file_move' | 'setting_change' | 'browser_back' | 'custom';

export interface UndoEntry {
  id: string;
  kind: UndoKind;
  description: string;
  createdAt: number;
  rollback: () => Promise<{ ok: boolean; message: string }>;
}

export interface BulkPreviewCard {
  id: string;
  title: string;
  operation: string;
  itemCount: number;
  items: string[];
  usesRecycleBin: boolean;
  requiresApproval: true;
}

/**
 * In-memory Undo stack (never persisted to disk).
 * Supports file rename/move rollback, setting value restore, and browser back.
 */
export class UndoManager {
  private stack: UndoEntry[] = [];
  private maxEntries: number;

  constructor(maxEntries = 30) {
    this.maxEntries = maxEntries;
  }

  push(entry: Omit<UndoEntry, 'id' | 'createdAt'>): UndoEntry {
    const full: UndoEntry = {
      ...entry,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
    };
    this.stack.push(full);
    if (this.stack.length > this.maxEntries) this.stack.shift();
    return full;
  }

  peek(): UndoEntry | null {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1] : null;
  }

  list(): Array<Pick<UndoEntry, 'id' | 'kind' | 'description' | 'createdAt'>> {
    return this.stack
      .slice()
      .reverse()
      .map(({ id, kind, description, createdAt }) => ({ id, kind, description, createdAt }));
  }

  async undoLast(): Promise<{ ok: boolean; message: string; undone?: string }> {
    const entry = this.stack.pop();
    if (!entry) {
      return { ok: false, message: 'Nothing to undo.' };
    }
    try {
      const res = await entry.rollback();
      return { ok: res.ok, message: res.message, undone: entry.description };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : `Failed to undo "${entry.description}".`,
        undone: entry.description,
      };
    }
  }

  clear(): void {
    this.stack = [];
  }
}

/** Build a preview card before bulk file or setting operations. Always prefers Recycle Bin for deletes. */
export function buildBulkPreviewCard(params: {
  title: string;
  operation: 'rename' | 'move' | 'delete' | 'update';
  items: string[];
}): BulkPreviewCard {
  return {
    id: crypto.randomUUID(),
    title: params.title,
    operation: params.operation,
    itemCount: params.items.length,
    items: params.items.slice(0, 10),
    usesRecycleBin: params.operation === 'delete',
    requiresApproval: true,
  };
}
