import React, { useState } from 'react';
import {
  Bookmark,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  ListTodo,
  Loader2,
  MapPin,
  ShieldAlert,
  Sparkles,
  Star,
} from 'lucide-react';
import type { Card } from '../lib/cardProtocol';

export interface NotebookEntry {
  id: string;
  title: string;
  summary: string;
  cardType: Card['type'];
  savedAt: number;
}

interface LiveCardsProps {
  cards: Card[];
  onSaveToTasks?: (items: Array<{ text: string; done?: boolean }>, title: string) => void;
  onSaveToNotebook?: (entry: NotebookEntry) => void;
  onApprovalDecision?: (id: string, approved: boolean, action: string) => void;
}

function summarizeCardForNotebook(card: Card): { title: string; summary: string } {
  switch (card.type) {
    case 'timeline':
      return {
        title: card.title,
        summary: card.stops.map((s) => (s.time ? `${s.time} ${s.label}` : s.label)).join(' → '),
      };
    case 'places':
      return {
        title: card.title || 'Saved Places',
        summary: card.items.map((i) => i.name).join(' • '),
      };
    case 'checklist':
      return {
        title: card.title,
        summary: card.items.map((i) => i.text).join(' • '),
      };
    case 'summary':
      return {
        title: card.title,
        summary: card.rows.map((r) => `${r.label}: ${r.value}`).join(' • '),
      };
    case 'comparison':
      return {
        title: card.title,
        summary: `${card.columns.join(' vs ')} (${card.rows.length} rows)`,
      };
    case 'image':
      return {
        title: 'Generated Image',
        summary: card.prompt,
      };
    case 'approval':
      return {
        title: card.action,
        summary: card.detail,
      };
    case 'task-progress':
      return {
        title: card.title,
        summary: `${card.steps.filter((s) => s.status === 'done').length}/${card.steps.length} steps complete`,
      };
  }
}

const SaveNotebookButton: React.FC<{
  card: Card;
  onSaveToNotebook?: (entry: NotebookEntry) => void;
}> = ({ card, onSaveToNotebook }) => {
  const [saved, setSaved] = useState(false);

  if (!onSaveToNotebook) return null;

  const handleClick = () => {
    if (saved) return;
    const { title, summary } = summarizeCardForNotebook(card);
    onSaveToNotebook({
      id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      summary,
      cardType: card.type,
      savedAt: Date.now(),
    });
    setSaved(true);
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition active:scale-95 ${
        saved
          ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
          : 'bg-[var(--bg-surface-soft)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
      }`}
    >
      {saved ? <Check className="h-3 w-3" strokeWidth={2.4} /> : <Bookmark className="h-3 w-3" />}
      <span>{saved ? 'Saved' : 'Save to Notebook'}</span>
    </button>
  );
};

const ChecklistCardRenderer: React.FC<{
  card: Extract<Card, { type: 'checklist' }>;
  onSaveToTasks?: (items: Array<{ text: string; done?: boolean }>, title: string) => void;
  onSaveToNotebook?: (entry: NotebookEntry) => void;
}> = ({ card, onSaveToTasks, onSaveToNotebook }) => {
  const [items, setItems] = useState(() =>
    card.items.map((item) => ({ text: item.text, done: Boolean(item.done) }))
  );
  const [savedTasks, setSavedTasks] = useState(false);

  const toggleItem = (idx: number) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, done: !it.done } : it)));
  };

  const handleSaveTasks = () => {
    if (!onSaveToTasks || savedTasks) return;
    onSaveToTasks(items, card.title);
    setSavedTasks(true);
  };

  return (
    <div className="mochi-clay w-full rounded-[22px] p-4">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-[14px] font-semibold text-[var(--ink-primary)] leading-snug">
          {card.title}
        </h3>
        <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
          {items.filter((i) => i.done).length}/{items.length}
        </span>
      </div>

      <div className="mt-2.5 space-y-1.5">
        {items.map((item, idx) => (
          <button
            key={`${item.text}-${idx}`}
            type="button"
            onClick={() => toggleItem(idx)}
            className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition hover:bg-[var(--bg-surface-soft)]"
          >
            <span
              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-md border transition ${
                item.done
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-soft)] bg-[var(--bg-surface)]'
              }`}
            >
              {item.done && <Check className="h-3 w-3" strokeWidth={2.6} />}
            </span>
            <span
              className={`text-[13px] leading-snug ${
                item.done ? 'line-through text-[var(--ink-muted)]' : 'text-[var(--ink-primary)]'
              }`}
            >
              {item.text}
            </span>
          </button>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-soft)]">
        {onSaveToTasks && (
          <button
            type="button"
            onClick={handleSaveTasks}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] font-medium transition active:scale-95 ${
              savedTasks
                ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                : 'bg-[var(--accent)] text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] hover:opacity-95'
            }`}
          >
            {savedTasks ? <Check className="h-3.5 w-3.5" /> : <ListTodo className="h-3.5 w-3.5" />}
            <span>{savedTasks ? 'Saved to Tasks' : 'Save to Tasks'}</span>
          </button>
        )}
        <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
      </div>
    </div>
  );
};

const ApprovalCardRenderer: React.FC<{
  card: Extract<Card, { type: 'approval' }>;
  onApprovalDecision?: (id: string, approved: boolean, action: string) => void;
  onSaveToNotebook?: (entry: NotebookEntry) => void;
}> = ({ card, onApprovalDecision, onSaveToNotebook }) => {
  const [decision, setDecision] = useState<'approved' | 'declined' | null>(null);

  const handleDecision = (approved: boolean) => {
    if (decision) return;
    setDecision(approved ? 'approved' : 'declined');
    onApprovalDecision?.(card.id, approved, card.action);
  };

  return (
    <div
      className={`w-full rounded-[18px] bg-[var(--bg-surface-soft)] p-4 shadow-[0_8px_24px_rgba(0,0,0,0.32)] border transition-colors ${
        decision === 'approved'
          ? 'border-[var(--ok)]/50'
          : 'border-[var(--border-soft)]'
      }`}
    >
      <div
        className={`flex items-center gap-2 text-[12px] font-bold uppercase tracking-[0.08em] ${
          decision === 'approved' ? 'text-[var(--ok)]' : 'text-[var(--accent)]'
        }`}
      >
        <ShieldAlert className="h-4 w-4 shrink-0" />
        <span>{decision === 'approved' ? 'Approved' : 'Before I go ahead'}</span>
      </div>

      <h3 className="mt-2 text-[14.5px] font-semibold text-[var(--ink-primary)] leading-snug">
        {card.action}
      </h3>

      {/* What happens box */}
      <div className="mt-2.5 rounded-[10px] bg-black/30 border border-[var(--border-soft)] px-3 py-2 text-[13px] leading-snug text-[var(--ink-muted)]">
        <span className="font-bold text-[var(--accent)]">What happens: </span>
        <span>{card.detail}</span>
      </div>

      {decision ? (
        <div className="mt-3.5 flex items-center justify-between gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-semibold ${
              decision === 'approved'
                ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                : 'bg-[var(--bg-surface)] text-[var(--ink-muted)]'
            }`}
          >
            <Check className="h-3.5 w-3.5" />
            {decision === 'approved' ? 'Approved — carrying this out' : 'Not now'}
          </span>
          <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
        </div>
      ) : (
        <div className="mt-3.5 space-y-2.5">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => handleDecision(true)}
              className="flex-1 min-h-[44px] rounded-[13px] bg-[var(--accent)] px-4 py-2 text-[14px] font-bold text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] transition hover:brightness-105 active:scale-[0.97]"
            >
              Yes, go ahead
            </button>
            <button
              type="button"
              onClick={() => handleDecision(false)}
              className="flex-1 min-h-[44px] rounded-[13px] bg-transparent border border-[var(--border-soft)] px-4 py-2 text-[14px] font-bold text-[var(--ink-muted)] transition hover:text-[var(--ink-primary)] hover:bg-[var(--bg-surface)] active:scale-[0.97]"
            >
              Not now
            </button>
          </div>
          <div className="flex justify-end">
            <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
          </div>
        </div>
      )}
    </div>
  );
};

export const LiveCards: React.FC<LiveCardsProps> = ({
  cards,
  onSaveToTasks,
  onSaveToNotebook,
  onApprovalDecision,
}) => {
  if (!cards || cards.length === 0) return null;

  return (
    <div className="space-y-2.5">
      {cards.map((card, index) => {
        switch (card.type) {
          case 'timeline':
            return (
              <div key={`timeline-${index}`} className="mochi-clay w-full rounded-[22px] p-4">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                    {card.title}
                  </h3>
                  <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
                </div>
                <ol className="relative space-y-3 pl-4 before:absolute before:left-[5px] before:top-1.5 before:bottom-1.5 before:w-[1.5px] before:bg-[var(--border-soft)]">
                  {card.stops.map((stop, sIdx) => (
                    <li key={`${stop.label}-${sIdx}`} className="relative">
                      <span className="absolute -left-[15px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent)] shadow-sm" />
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                          {stop.label}
                        </span>
                        {stop.time && (
                          <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-[var(--bg-surface-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-muted)]">
                            <Clock className="h-2.5 w-2.5" />
                            {stop.time}
                          </span>
                        )}
                      </div>
                      {stop.note && (
                        <p className="mt-0.5 text-[12px] leading-snug text-[var(--ink-muted)]">
                          {stop.note}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            );

          case 'places':
            return (
              <div key={`places-${index}`} className="mochi-clay w-full rounded-[22px] p-4">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                    {card.title || 'Recommended Places'}
                  </h3>
                  <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
                </div>
                <div className="space-y-2">
                  {card.items.map((place, pIdx) => (
                    <div
                      key={`${place.name}-${pIdx}`}
                      className="rounded-2xl bg-[var(--bg-surface-soft)] p-3 border border-[var(--border-soft)]"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <MapPin className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          <span className="truncate text-[13.5px] font-semibold text-[var(--ink-primary)]">
                            {place.name}
                          </span>
                        </div>
                        {place.rating && (
                          <span className="shrink-0 inline-flex items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                            <Star className="h-2.5 w-2.5 fill-current" />
                            {place.rating}
                          </span>
                        )}
                      </div>
                      {(place.hours || place.distance) && (
                        <p className="mt-1 text-[11.5px] text-[var(--ink-muted)]">
                          {[place.hours, place.distance].filter(Boolean).join(' • ')}
                        </p>
                      )}
                      {place.note && (
                        <p className="mt-1 text-[12.5px] leading-snug text-[var(--ink-muted)]">
                          {place.note}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );

          case 'checklist':
            return (
              <ChecklistCardRenderer
                key={`checklist-${index}`}
                card={card}
                onSaveToTasks={onSaveToTasks}
                onSaveToNotebook={onSaveToNotebook}
              />
            );

          case 'summary':
            return (
              <div key={`summary-${index}`} className="mochi-clay w-full rounded-[22px] p-4">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                    {card.title}
                  </h3>
                  <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
                </div>
                <dl className="divide-y divide-[var(--border-soft)] text-[13px]">
                  {card.rows.map((row, rIdx) => (
                    <div
                      key={`${row.label}-${rIdx}`}
                      className="flex items-center justify-between gap-4 py-2 first:pt-0 last:pb-0"
                    >
                      <dt className="text-[var(--ink-muted)]">{row.label}</dt>
                      <dd className="text-right font-medium text-[var(--ink-primary)]">
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            );

          case 'comparison':
            return (
              <div key={`comparison-${index}`} className="mochi-clay w-full rounded-[22px] p-4">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                    {card.title}
                  </h3>
                  <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[12px]">
                    <thead>
                      <tr className="border-b border-[var(--border-soft)] text-[var(--ink-muted)]">
                        <th className="py-1.5 pr-2 font-medium" />
                        {card.columns.map((col, cIdx) => (
                          <th
                            key={`${col}-${cIdx}`}
                            className="py-1.5 px-2 font-semibold text-[var(--ink-primary)]"
                          >
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-soft)]">
                      {card.rows.map((row, rIdx) => (
                        <tr key={`${row.label}-${rIdx}`}>
                          <td className="py-2 pr-2 font-medium text-[var(--ink-muted)]">
                            {row.label}
                          </td>
                          {row.values.map((val, vIdx) => (
                            <td key={vIdx} className="py-2 px-2 text-[var(--ink-primary)]">
                              {val}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );

          case 'image':
            return (
              <div key={`image-${index}`} className="mochi-clay w-full overflow-hidden rounded-[22px]">
                <img
                  src={card.url}
                  alt={card.prompt}
                  className="aspect-square w-full object-cover bg-[var(--bg-surface-soft)]"
                />
                <div className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <p className="text-[12.5px] text-[var(--ink-muted)] line-clamp-2">
                    {card.prompt}
                  </p>
                  <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
                </div>
              </div>
            );

          case 'approval':
            return (
              <ApprovalCardRenderer
                key={`approval-${card.id}-${index}`}
                card={card}
                onApprovalDecision={onApprovalDecision}
                onSaveToNotebook={onSaveToNotebook}
              />
            );

          case 'task-progress':
            return (
              <div
                key={`progress-${card.id}-${index}`}
                className="mochi-clay w-full rounded-[22px] p-4"
              >
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                      {card.title}
                    </h3>
                  </div>
                  <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
                </div>
                <div className="space-y-2">
                  {card.steps.map((step, sIdx) => (
                    <div
                      key={`${step.text}-${sIdx}`}
                      className="flex items-center gap-2.5 text-[13px]"
                    >
                      {step.status === 'done' ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--ok)]" />
                      ) : step.status === 'running' ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]" />
                      ) : (
                        <Circle className="h-4 w-4 shrink-0 text-[var(--ink-muted)] opacity-50" />
                      )}
                      <span
                        className={
                          step.status === 'done'
                            ? 'text-[var(--ink-muted)]'
                            : step.status === 'running'
                              ? 'font-medium text-[var(--ink-primary)]'
                              : 'text-[var(--ink-muted)] opacity-75'
                        }
                      >
                        {step.text}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
        }
      })}
    </div>
  );
};
