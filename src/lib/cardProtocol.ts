export interface TimelineStop {
  label: string;
  time?: string;
  note?: string;
}

export interface TimelineCard {
  type: 'timeline';
  title: string;
  stops: TimelineStop[];
}

export interface PlaceItem {
  name: string;
  rating?: string;
  hours?: string;
  distance?: string;
  note?: string;
}

export interface PlacesCard {
  type: 'places';
  title?: string;
  items: PlaceItem[];
}

export interface ChecklistItem {
  text: string;
  done?: boolean;
}

export interface ChecklistCard {
  type: 'checklist';
  title: string;
  items: ChecklistItem[];
}

export interface SummaryRow {
  label: string;
  value: string;
}

export interface SummaryCard {
  type: 'summary';
  title: string;
  rows: SummaryRow[];
}

export interface ComparisonRow {
  label: string;
  values: string[];
}

export interface ComparisonCard {
  type: 'comparison';
  title: string;
  columns: string[];
  rows: ComparisonRow[];
}

export interface ImageCard {
  type: 'image';
  url: string;
  prompt: string;
}

export interface ApprovalCard {
  type: 'approval';
  id: string;
  action: string;
  detail: string;
  /** Set once someone has answered. */
  decided?: 'approved' | 'denied';
}

export interface TaskProgressStep {
  text: string;
  status: 'done' | 'running' | 'pending';
}

export interface TaskProgressCard {
  type: 'task-progress';
  id: string;
  title: string;
  steps: TaskProgressStep[];
}

export type Card =
  | TimelineCard
  | PlacesCard
  | ChecklistCard
  | SummaryCard
  | ComparisonCard
  | ImageCard
  | ApprovalCard
  | TaskProgressCard;

export interface MuseReply {
  say: string;
  cards: Card[];
  chips: string[];
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateCard(value: unknown): Card | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null;

  switch (value.type) {
    case 'timeline': {
      const title = asNonEmptyString(value.title);
      if (!title || !Array.isArray(value.stops)) return null;
      const stops: TimelineStop[] = [];
      for (const s of value.stops) {
        if (!isRecord(s)) continue;
        const label = asNonEmptyString(s.label);
        if (!label) continue;
        const stop: TimelineStop = { label };
        const time = asOptionalString(s.time);
        const note = asOptionalString(s.note);
        if (time) stop.time = time;
        if (note) stop.note = note;
        stops.push(stop);
      }
      if (stops.length === 0) return null;
      return { type: 'timeline', title, stops };
    }

    case 'places': {
      if (!Array.isArray(value.items)) return null;
      const items: PlaceItem[] = [];
      for (const item of value.items) {
        if (!isRecord(item)) continue;
        const name = asNonEmptyString(item.name);
        if (!name) continue;
        const place: PlaceItem = { name };
        const rating = asOptionalString(item.rating);
        const hours = asOptionalString(item.hours);
        const distance = asOptionalString(item.distance);
        const note = asOptionalString(item.note);
        if (rating) place.rating = rating;
        if (hours) place.hours = hours;
        if (distance) place.distance = distance;
        if (note) place.note = note;
        items.push(place);
      }
      if (items.length === 0) return null;
      const title = asOptionalString(value.title);
      return title ? { type: 'places', title, items } : { type: 'places', items };
    }

    case 'checklist': {
      const title = asNonEmptyString(value.title);
      if (!title || !Array.isArray(value.items)) return null;
      const items: ChecklistItem[] = [];
      for (const item of value.items) {
        if (typeof item === 'string') {
          const text = asNonEmptyString(item);
          if (text) items.push({ text });
          continue;
        }
        if (!isRecord(item)) continue;
        const text = asNonEmptyString(item.text ?? item.label ?? item.title);
        if (!text) continue;
        const entry: ChecklistItem = { text };
        if (typeof item.done === 'boolean') entry.done = item.done;
        items.push(entry);
      }
      if (items.length === 0) return null;
      return { type: 'checklist', title, items };
    }

    case 'summary': {
      const title = asNonEmptyString(value.title);
      if (!title || !Array.isArray(value.rows)) return null;
      const rows: SummaryRow[] = [];
      for (const row of value.rows) {
        if (!isRecord(row)) continue;
        const label = asNonEmptyString(row.label);
        const val = asOptionalString(row.value);
        if (!label || !val) continue;
        rows.push({ label, value: val });
      }
      if (rows.length === 0) return null;
      return { type: 'summary', title, rows };
    }

    case 'comparison': {
      const title = asNonEmptyString(value.title);
      if (!title || !Array.isArray(value.columns) || !Array.isArray(value.rows)) return null;
      const columns = value.columns
        .map((c) => asNonEmptyString(c))
        .filter((c): c is string => c !== null);
      if (columns.length === 0) return null;
      const rows: ComparisonRow[] = [];
      for (const row of value.rows) {
        if (!isRecord(row)) continue;
        const label = asNonEmptyString(row.label);
        if (!label || !Array.isArray(row.values)) continue;
        const values = row.values
          .map((v) => asOptionalString(v))
          .filter((v): v is string => v !== undefined);
        if (values.length === 0) continue;
        rows.push({ label, values });
      }
      if (rows.length === 0) return null;
      return { type: 'comparison', title, columns, rows };
    }

    case 'image': {
      const url = asNonEmptyString(value.url);
      const prompt = asNonEmptyString(value.prompt);
      if (!url || !prompt) return null;
      return { type: 'image', url, prompt };
    }

    case 'approval': {
      const id = asNonEmptyString(value.id);
      const action = asNonEmptyString(value.action);
      const detail = asNonEmptyString(value.detail);
      if (!id || !action || !detail) return null;
      const decided = value.decided === 'approved' || value.decided === 'denied' ? value.decided : undefined;
      return { type: 'approval', id, action, detail, ...(decided ? { decided } : {}) };
    }

    case 'task-progress': {
      const id = asNonEmptyString(value.id);
      const title = asNonEmptyString(value.title);
      if (!id || !title || !Array.isArray(value.steps)) return null;
      const steps: TaskProgressStep[] = [];
      for (const step of value.steps) {
        if (!isRecord(step)) continue;
        const text = asNonEmptyString(step.text);
        const status = step.status;
        if (!text || (status !== 'done' && status !== 'running' && status !== 'pending')) {
          continue;
        }
        steps.push({ text, status });
      }
      if (steps.length === 0) return null;
      return { type: 'task-progress', id, title, steps };
    }

    default:
      return null;
  }
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function isMuseReply(value: unknown): value is MuseReply {
  if (!isRecord(value)) return false;
  if (typeof value.say !== 'string') return false;
  if (!Array.isArray(value.cards) || !Array.isArray(value.chips)) return false;
  if (value.chips.length > 3) return false;
  if (!value.chips.every((c) => typeof c === 'string' && c.trim().length > 0)) return false;
  return value.cards.every((c) => validateCard(c) !== null);
}

export function parseMuseReply(raw: string): MuseReply {
  const cleaned = stripCodeFences(raw);
  if (!cleaned) {
    return { say: raw, cards: [], chips: [] };
  }

  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (!isRecord(parsed) || typeof parsed.say !== 'string') {
      return { say: raw, cards: [], chips: [] };
    }

    const cards: Card[] = Array.isArray(parsed.cards)
      ? parsed.cards
          .map((c) => validateCard(c))
          .filter((c): c is Card => c !== null)
      : [];

    const chips: string[] = Array.isArray(parsed.chips)
      ? parsed.chips
          .map((c) => asNonEmptyString(c))
          .filter((c): c is string => c !== null)
          .slice(0, 3)
      : [];

    return {
      say: parsed.say.trim(),
      cards,
      chips,
    };
  } catch {
    return { say: raw, cards: [], chips: [] };
  }
}
