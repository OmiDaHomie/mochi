import React, { useMemo, useState } from 'react';
import {
  ArrowRightCircle,
  Check,
  FileText,
  Lightbulb,
  Pin,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { WorkspaceNote, WorkspaceNoteKind } from '../lib/workspaceClient';

interface NotesViewProps {
  notes: WorkspaceNote[];
  onCreate: (input: { kind: WorkspaceNoteKind; title: string; body: string; tags: string[] }) => Promise<void>;
  onUpdate: (id: string, patch: Partial<Pick<WorkspaceNote, 'kind' | 'title' | 'body' | 'tags' | 'pinned'>>) => Promise<void>;
  onDelete: (note: WorkspaceNote) => Promise<void>;
  onUndoDelete: (note: WorkspaceNote) => Promise<void>;
  onPromoteToTask: (note: WorkspaceNote) => Promise<void>;
}

export const NotesView: React.FC<NotesViewProps> = ({
  notes,
  onCreate,
  onUpdate,
  onDelete,
  onUndoDelete,
  onPromoteToTask,
}) => {
  const [filter, setFilter] = useState<'all' | WorkspaceNoteKind>('all');
  const [showAdd, setShowAdd] = useState(false);
  const [draftKind, setDraftKind] = useState<WorkspaceNoteKind>('note');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editTags, setEditTags] = useState('');
  const [deletedUndo, setDeletedUndo] = useState<WorkspaceNote | null>(null);
  const [promotedId, setPromotedId] = useState<string | null>(null);

  const visible = useMemo(() => {
    const filtered = filter === 'all' ? notes : notes.filter((n) => n.kind === filter);
    return [...filtered].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
  }, [notes, filter]);

  const parseTags = (raw: string) =>
    raw
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

  const submitNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftTitle.trim()) return;
    await onCreate({
      kind: draftKind,
      title: draftTitle.trim(),
      body: draftBody.trim(),
      tags: parseTags(draftTags),
    });
    setDraftTitle('');
    setDraftBody('');
    setDraftTags('');
    setShowAdd(false);
  };

  const startEdit = (n: WorkspaceNote) => {
    setEditingId(n.id);
    setEditTitle(n.title);
    setEditBody(n.body);
    setEditTags(n.tags.join(', '));
  };

  const saveEdit = async (id: string) => {
    if (!editTitle.trim()) return;
    await onUpdate(id, {
      title: editTitle.trim(),
      body: editBody.trim(),
      tags: parseTags(editTags),
    });
    setEditingId(null);
  };

  const handleDelete = async (note: WorkspaceNote) => {
    setDeletedUndo(note);
    await onDelete(note);
  };

  const handlePromote = async (note: WorkspaceNote) => {
    await onPromoteToTask(note);
    setPromotedId(note.id);
    setTimeout(() => setPromotedId((cur) => (cur === note.id ? null : cur)), 1800);
  };

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-y-auto px-4 pt-4 pb-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-[16px] font-bold tracking-tight">Notes & Ideas</h2>
        </div>
        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-3 py-1.5 text-[12px] font-semibold text-white shadow-sm hover:opacity-90 active:scale-95"
        >
          {showAdd ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          {showAdd ? 'Close' : 'New'}
        </button>
      </div>

      {/* Filter pills */}
      <div className="flex items-center gap-1.5">
        {(['all', 'note', 'idea'] as const).map((tab) => {
          const active = filter === tab;
          const label = tab === 'all' ? 'All' : tab === 'note' ? 'Notes' : 'Ideas';
          return (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors ${
                active
                  ? 'bg-[var(--accent)]/18 text-[var(--accent)] border border-[var(--accent)]/40'
                  : 'bg-[var(--bg-surface-soft)] text-[var(--ink-muted)] border border-transparent hover:text-[var(--ink-primary)]'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Create form */}
      {showAdd && (
        <form
          onSubmit={(e) => void submitNew(e)}
          className="rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-3 space-y-2 shadow-[var(--shadow-clay)]"
        >
          <div className="flex items-center gap-2">
            {(['note', 'idea'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setDraftKind(k)}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                  draftKind === k
                    ? 'bg-[var(--accent)] text-white'
                    : 'bg-[var(--bg-surface-soft)] text-[var(--ink-muted)]'
                }`}
              >
                {k === 'idea' ? <Lightbulb className="h-3 w-3" /> : <FileText className="h-3 w-3" />}
                {k === 'idea' ? 'Idea' : 'Note'}
              </button>
            ))}
          </div>
          <input
            type="text"
            placeholder="Title…"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-3 py-2 text-[13px] outline-none focus:border-[var(--accent)]"
            autoFocus
          />
          <textarea
            placeholder="Write details…"
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
            rows={3}
            className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-3 py-2 text-[12.5px] outline-none focus:border-[var(--accent)] resize-none"
          />
          <input
            type="text"
            placeholder="Tags (comma separated, optional)"
            value={draftTags}
            onChange={(e) => setDraftTags(e.target.value)}
            className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-3 py-1.5 text-[12px] outline-none focus:border-[var(--accent)]"
          />
          <div className="flex justify-end">
            <button
              type="submit"
              className="rounded-xl bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-semibold text-white"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {/* Undo toast */}
      {deletedUndo && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface)] px-3 py-2 text-[12px]">
          <span className="truncate text-[var(--ink-muted)]">Deleted “{deletedUndo.title}”</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const n = deletedUndo;
                setDeletedUndo(null);
                void onUndoDelete(n);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)]/15 px-2 py-1 text-[11px] font-semibold text-[var(--accent)]"
            >
              <RotateCcw className="h-3 w-3" /> Undo
            </button>
            <button
              type="button"
              onClick={() => setDeletedUndo(null)}
              className="p-0.5 text-[var(--ink-muted)]"
              aria-label="Dismiss"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* List */}
      {visible.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-soft)] px-4 py-8 text-center text-[12.5px] text-[var(--ink-muted)]">
          No {filter === 'all' ? 'notes or ideas' : `${filter}s`} yet. Tap <b>+ New</b> to add one.
        </div>
      ) : (
        <div className="space-y-2">
          {visible.map((note) => {
            const isEditing = editingId === note.id;
            return (
              <div
                key={note.id}
                className="rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-3 space-y-2 shadow-sm"
              >
                {isEditing ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-2.5 py-1.5 text-[13px] font-semibold outline-none focus:border-[var(--accent)]"
                    />
                    <textarea
                      value={editBody}
                      onChange={(e) => setEditBody(e.target.value)}
                      rows={3}
                      className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-2.5 py-1.5 text-[12px] outline-none focus:border-[var(--accent)] resize-none"
                    />
                    <input
                      type="text"
                      value={editTags}
                      onChange={(e) => setEditTags(e.target.value)}
                      placeholder="Tags (comma separated)"
                      className="w-full rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] px-2.5 py-1 text-[11.5px] outline-none focus:border-[var(--accent)]"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-lg px-2.5 py-1 text-[11.5px] text-[var(--ink-muted)]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void saveEdit(note.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-semibold text-white"
                      >
                        <Check className="h-3 w-3" /> Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => startEdit(note)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          {note.kind === 'idea' ? (
                            <Lightbulb className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          ) : (
                            <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                          )}
                          <span className="truncate text-[13.5px] font-semibold text-[var(--ink-primary)]">
                            {note.title}
                          </span>
                        </div>
                        {note.body && (
                          <p className="mt-1 whitespace-pre-wrap text-[12px] text-[var(--ink-muted)] line-clamp-3">
                            {note.body}
                          </p>
                        )}
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void onUpdate(note.id, { pinned: !note.pinned })}
                          className={`rounded-lg p-1.5 transition-colors ${
                            note.pinned
                              ? 'bg-[var(--accent)]/15 text-[var(--accent)]'
                              : 'text-[var(--ink-muted)] hover:bg-[var(--bg-surface-soft)]'
                          }`}
                          title={note.pinned ? 'Unpin' : 'Pin'}
                        >
                          <Pin className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePromote(note)}
                          className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--bg-surface-soft)] hover:text-[var(--accent)]"
                          title="Promote to Task"
                        >
                          {promotedId === note.id ? (
                            <Check className="h-3.5 w-3.5 text-[var(--ok)]" />
                          ) : (
                            <ArrowRightCircle className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(note)}
                          className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                          title="Delete"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    {note.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {note.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full bg-[var(--bg-surface-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--ink-muted)]"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
