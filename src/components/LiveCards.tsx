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
  Star,
  X,
} from 'lucide-react';
import type { Card } from '../lib/cardProtocol';
import { CheckBox } from './ui';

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
      className={`inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3 text-[15px] transition-colors ${
        saved
          ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
          : 'text-[var(--ink-muted)] hover:bg-[var(--bg-surface-soft)] hover:text-[var(--ink-primary)]'
      }`}
    >
      {saved ? <Check className="h-3 w-3" strokeWidth={2.4} /> : <Bookmark className="h-4 w-4" strokeWidth={1.6} />}
      <span>{saved ? 'Saved' : 'Save to notes'}</span>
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
    <div className="mochi-clay w-full rounded-2xl p-4">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-[16px] font-medium text-[var(--ink-primary)] leading-snug">
          {card.title}
        </h3>
        <span className="shrink-0 text-[14px] tabular-nums text-[var(--ink-muted)]">
          {items.filter((i) => i.done).length}/{items.length}
        </span>
      </div>

      <div className="mt-1 divide-y divide-[var(--border-soft)]">
        {items.map((item, idx) => (
          <button
            key={`${item.text}-${idx}`}
            type="button"
            onClick={() => toggleItem(idx)}
            className="flex w-full items-center min-h-11 gap-3 text-left"
          >
            <CheckBox checked={item.done} />
            <span
              className={`text-[15px] leading-snug ${
                item.done ? 'text-[var(--ink-muted)]' : 'text-[var(--ink-primary)]'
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
            className={`inline-flex min-h-10 items-center gap-2 rounded-[10px] px-3 text-[15px] font-medium transition-colors ${
              savedTasks
                ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                : 'bg-[var(--accent)] text-[var(--accent-ink)] hover:opacity-95'
            }`}
          >
            {savedTasks ? <Check className="h-3.5 w-3.5" /> : <ListTodo className="h-3.5 w-3.5" />}
            <span>{savedTasks ? 'Saved to tasks' : 'Save to tasks'}</span>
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
}> = ({ card, onApprovalDecision }) => {
  const [decision, setDecision] = useState<'approved' | 'declined' | null>(null);

  const handleDecision = (approved: boolean) => {
    if (decision) return;
    setDecision(approved ? 'approved' : 'declined');
    onApprovalDecision?.(card.id, approved, card.action);
  };

  if (decision) {
    return (
      <p className="flex items-center gap-2 text-[15px] text-[var(--ink-muted)]">
        {decision === 'approved' ? (
          <Check className="h-[18px] w-[18px] shrink-0 text-[var(--ok)]" strokeWidth={2} />
        ) : (
          <X className="h-[18px] w-[18px] shrink-0" strokeWidth={1.8} />
        )}
        <span className="min-w-0 break-words">
          {decision === 'approved' ? 'You said yes: ' : 'Not now: '}
          {card.action}
        </span>
      </p>
    );
  }

  // Cream is kept for this card alone, so it always means Mochi needs an answer.
  return (
    <section
      aria-label="Mochi needs your answer"
      className="w-full rounded-2xl bg-[var(--mochi-paper)] p-5 text-[var(--mochi-ink)] shadow-[var(--shadow-pop)]"
    >
      <h3 className="break-words font-display text-[22px] font-medium leading-7">{card.action}</h3>
      <p className="mt-2 whitespace-pre-wrap break-words text-[16px] leading-6">{card.detail}</p>
      <div className="mt-5 flex gap-2">
        <button
          type="button"
          onClick={() => handleDecision(true)}
          className="min-h-12 flex-1 rounded-[10px] bg-[var(--mochi-ink)] px-3 text-[16px] font-medium text-[var(--mochi-paper)] transition-opacity hover:opacity-90"
        >
          Yes, go ahead
        </button>
        <button
          type="button"
          onClick={() => handleDecision(false)}
          className="min-h-12 flex-1 rounded-[10px] border border-current px-3 text-[16px] font-medium transition-colors hover:bg-black/5"
        >
          Not now
        </button>
      </div>
    </section>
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
              <div key={`timeline-${index}`} className="mochi-clay w-full rounded-2xl p-4">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h3 className="text-[16px] font-medium text-[var(--ink-primary)]">
                    {card.title}
                  </h3>
                  <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
                </div>
                <ol className="relative space-y-3 pl-4 before:absolute before:left-[5px] before:top-1.5 before:bottom-1.5 before:w-[1.5px] before:bg-[var(--border-soft)]">
                  {card.stops.map((stop, sIdx) => (
                    <li key={`${stop.label}-${sIdx}`} className="relative">
                      <span className="absolute -left-[15px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent)] shadow-sm" />
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[15px] font-medium text-[var(--ink-primary)]">
                          {stop.label}
                        </span>
                        {stop.time && (
                          <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-[var(--bg-surface-soft)] px-2 py-0.5 text-[13px] font-medium text-[var(--ink-muted)]">
                            <Clock className="h-2.5 w-2.5" />
                            {stop.time}
                          </span>
                        )}
                      </div>
                      {stop.note && (
                        <p className="mt-0.5 text-[13px] leading-snug text-[var(--ink-muted)]">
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
              <div key={`places-${index}`} className="mochi-clay w-full rounded-2xl p-4">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <h3 className="text-[16px] font-medium text-[var(--ink-primary)]">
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
                          <span className="truncate text-[15px] font-medium text-[var(--ink-primary)]">
                            {place.name}
                          </span>
                        </div>
                        {place.rating && (
                          <span className="shrink-0 inline-flex items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[13px] font-medium text-[var(--accent)]">
                            <Star className="h-2.5 w-2.5 fill-current" />
                            {place.rating}
                          </span>
                        )}
                      </div>
                      {(place.hours || place.distance) && (
                        <p className="mt-1 text-[13px] text-[var(--ink-muted)]">
                          {[place.hours, place.distance].filter(Boolean).join(' • ')}
                        </p>
                      )}
                      {place.note && (
                        <p className="mt-1 text-[14px] leading-snug text-[var(--ink-muted)]">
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
              <div key={`summary-${index}`} className="mochi-clay w-full rounded-2xl p-4">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <h3 className="text-[16px] font-medium text-[var(--ink-primary)]">
                    {card.title}
                  </h3>
                  <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
                </div>
                <dl className="divide-y divide-[var(--border-soft)] text-[14px]">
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
              <div key={`comparison-${index}`} className="mochi-clay w-full rounded-2xl p-4">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <h3 className="text-[16px] font-medium text-[var(--ink-primary)]">
                    {card.title}
                  </h3>
                  <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[13px]">
                    <thead>
                      <tr className="border-b border-[var(--border-soft)] text-[var(--ink-muted)]">
                        <th className="py-1.5 pr-2 font-medium" />
                        {card.columns.map((col, cIdx) => (
                          <th
                            key={`${col}-${cIdx}`}
                            className="py-1.5 px-2 font-medium text-[var(--ink-primary)]"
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
              <div key={`image-${index}`} className="mochi-clay w-full overflow-hidden rounded-2xl">
                <img
                  src={card.url}
                  alt={card.prompt}
                  className="aspect-square w-full object-cover bg-[var(--bg-surface-soft)]"
                />
                <div className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <p className="text-[14px] text-[var(--ink-muted)] line-clamp-2">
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
              />
            );

          case 'task-progress':
            return (
              <div
                key={`progress-${card.id}-${index}`}
                className="mochi-clay w-full rounded-2xl p-4"
              >
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-1.5">
                    <h3 className="text-[16px] font-medium text-[var(--ink-primary)]">
                      {card.title}
                    </h3>
                  </div>
                  <SaveNotebookButton card={card} onSaveToNotebook={onSaveToNotebook} />
                </div>
                <div className="space-y-2">
                  {card.steps.map((step, sIdx) => (
                    <div
                      key={`${step.text}-${sIdx}`}
                      className="flex items-center gap-2.5 text-[14px]"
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
