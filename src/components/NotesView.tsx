import React, { useEffect, useMemo, useState } from 'react';
import { Check, FileText, Lightbulb, MoreHorizontal, Pin, Plus, X } from 'lucide-react';
import type { WorkspaceNote, WorkspaceNoteKind } from '../lib/workspaceClient';
import { field, iconButton, Page, PageTitle, primaryButton, quietButton, Segmented, UndoBar } from './ui';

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

  const [menuId, setMenuId] = useState<string | null>(null);

  useEffect(() => {
    if (!menuId) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as Element).closest('[data-note-menu]')) setMenuId(null);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menuId]);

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

  const editForm = (note: WorkspaceNote) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void saveEdit(note.id);
      }}
      className="space-y-2 py-4"
    >
      <input type="text" aria-label="Title" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className={field} autoFocus />
      <textarea aria-label="Note" value={editBody} onChange={(e) => setEditBody(e.target.value)} rows={5} className={`${field} resize-y`} />
      <input
        type="text"
        aria-label="Tags"
        value={editTags}
        onChange={(e) => setEditTags(e.target.value)}
        placeholder="Tags, separated by commas"
        className={field}
      />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setEditingId(null)} className={quietButton}>
          Cancel
        </button>
        <button type="submit" className={primaryButton}>
          Save
        </button>
      </div>
    </form>
  );

  const menu = (note: WorkspaceNote) => (
    <div className="relative -mr-3 -mt-2.5 shrink-0" data-note-menu>
      <button
        type="button"
        onClick={() => setMenuId(menuId === note.id ? null : note.id)}
        aria-label={`More for ${note.title}`}
        aria-expanded={menuId === note.id}
        className={iconButton}
      >
        {promotedId === note.id ? (
          <Check className="h-5 w-5 text-[var(--ok)]" strokeWidth={1.8} />
        ) : (
          <MoreHorizontal className="h-5 w-5" strokeWidth={1.8} />
        )}
      </button>
      {menuId === note.id && (
        <div className="absolute right-0 top-11 z-20 w-[176px] rounded-xl border border-[var(--border-soft)] bg-[var(--bg-surface-soft)] p-1 shadow-[var(--shadow-pop)]">
          {(
            [
              ['Edit', () => startEdit(note)],
              [note.pinned ? 'Unpin' : 'Pin', () => void onUpdate(note.id, { pinned: !note.pinned })],
              ['Make a task', () => void handlePromote(note)],
              ['Delete', () => void handleDelete(note)],
            ] as const
          ).map(([label, run]) => (
            <button
              key={label}
              type="button"
              onClick={() => {
                setMenuId(null);
                run();
              }}
              className={`flex h-11 w-full items-center rounded-lg px-3 text-left text-[15px] transition-colors hover:bg-[var(--bg-canvas)] ${
                label === 'Delete' ? 'text-[var(--danger)]' : ''
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const pinned = visible.filter((n) => n.pinned);
  const others = visible.filter((n) => !n.pinned);

  return (
    <Page>
      <div className="flex items-center justify-between gap-2">
        <PageTitle>Notes</PageTitle>
        <button type="button" onClick={() => setShowAdd((v) => !v)} className={showAdd ? quietButton : primaryButton}>
          {showAdd ? <X className="h-[18px] w-[18px]" strokeWidth={1.8} /> : <Plus className="h-[18px] w-[18px]" strokeWidth={1.8} />}
          {showAdd ? 'Close' : 'New'}
        </button>
      </div>

      <div className="mt-3">
        <Segmented
          label="Show"
          options={[
            { id: 'all', label: 'All' },
            { id: 'note', label: 'Notes' },
            { id: 'idea', label: 'Ideas' },
          ]}
          value={filter}
          onChange={setFilter}
        />
      </div>

      {showAdd && (
        <form
          onSubmit={(e) => void submitNew(e)}
          className="mt-4 space-y-2 rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] p-3"
        >
          <Segmented
            label="Kind"
            options={[
              { id: 'note', label: 'Note' },
              { id: 'idea', label: 'Idea' },
            ]}
            value={draftKind}
            onChange={setDraftKind}
          />
          <input type="text" aria-label="Title" placeholder="Title" value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)} className={field} autoFocus />
          <textarea aria-label="Note" placeholder="Write the details" value={draftBody} onChange={(e) => setDraftBody(e.target.value)} rows={4} className={`${field} resize-y`} />
          <input type="text" aria-label="Tags" placeholder="Tags, separated by commas" value={draftTags} onChange={(e) => setDraftTags(e.target.value)} className={field} />
          <div className="flex justify-end">
            <button type="submit" className={primaryButton}>
              Save
            </button>
          </div>
        </form>
      )}

      {deletedUndo && (
        <div className="mt-4">
          <UndoBar
            title={deletedUndo.title}
            onUndo={() => {
              void onUndoDelete(deletedUndo);
              setDeletedUndo(null);
            }}
            onDismiss={() => setDeletedUndo(null)}
          />
        </div>
      )}

      {visible.length === 0 && !showAdd && (
        <p className="mt-12 text-center text-[16px] text-[var(--ink-muted)]">
          {filter === 'idea' ? 'No ideas yet' : 'No notes yet'}
        </p>
      )}

      {pinned.map((note) => (
        <article key={note.id} className="mt-4 rounded-2xl border border-[var(--border-soft)] bg-[var(--bg-surface)] px-5">
          {editingId === note.id ? (
            editForm(note)
          ) : (
            <div className="py-5">
              <div className="flex items-start gap-2">
                <p className="flex flex-1 items-center gap-2 text-[14px] leading-6 text-[var(--ink-muted)]">
                  <Pin className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.6} /> Pinned
                </p>
                {menu(note)}
              </div>
              <h2 className="mt-1 break-words font-display text-[24px] leading-8">{note.title}</h2>
              {note.body && <p className="mt-2 whitespace-pre-wrap break-words text-[16px] leading-6">{note.body}</p>}
              {note.tags.length > 0 && <p className="mt-3 text-[14px] text-[var(--ink-muted)]">{note.tags.join(', ')}</p>}
            </div>
          )}
        </article>
      ))}

      <div className="mt-2 divide-y divide-[var(--border-soft)]">
        {others.map((note) => {
          const Icon = note.kind === 'idea' ? Lightbulb : FileText;
          return (
            <article key={note.id}>
              {editingId === note.id ? (
                editForm(note)
              ) : (
                <div className="flex gap-3 py-4">
                  <Icon
                    className="mt-[3px] h-[18px] w-[18px] shrink-0 text-[var(--ink-muted)]"
                    strokeWidth={1.6}
                    aria-label={note.kind === 'idea' ? 'Idea' : 'Note'}
                  />
                  <button type="button" onClick={() => startEdit(note)} className="min-w-0 flex-1 text-left">
                    <h2 className="break-words text-[16px] font-medium leading-6">{note.title}</h2>
                    {note.body && (
                      <p className="mt-1 line-clamp-4 whitespace-pre-wrap break-words text-[15px] leading-[22px] text-[var(--ink-muted)]">{note.body}</p>
                    )}
                    {note.tags.length > 0 && <p className="mt-2 text-[14px] text-[var(--ink-muted)]">{note.tags.join(', ')}</p>}
                  </button>
                  {menu(note)}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </Page>
  );
};
