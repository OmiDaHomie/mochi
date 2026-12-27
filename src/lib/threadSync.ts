import type { ChatMessage, ChatThread } from '../types';
import { parseMuseReply } from './cardProtocol';
import type { ServerThreadDetail, ServerThreadSummary } from './agentClient';

/** The server stores photos as bare base64, without saying which kind of image it is. */
const toDataUrl = (b64: string): string => {
  if (b64.startsWith('data:')) return b64;
  const type = b64.startsWith('iVBOR') ? 'png' : b64.startsWith('R0lG') ? 'gif' : b64.startsWith('UklGR') ? 'webp' : 'jpeg';
  return `data:image/${type};base64,${b64}`;
};

/** A server chat as the screen shows it: one bubble per reply, however many steps the reply took. */
export function toChatMessages(detail: ServerThreadDetail): ChatMessage[] {
  const out: ChatMessage[] = [];
  detail.messages.forEach((m, i) => {
    const base = { id: `${detail.id}-m-${i}`, timestamp: m.created_at ?? detail.updated_at };
    if (m.role === 'user') {
      out.push({ ...base, role: 'user', content: m.content, ...(m.images?.length ? { images: m.images.map(toDataUrl) } : {}) });
      return;
    }
    if (m.role !== 'assistant') return;
    const { say, cards, chips } = parseMuseReply(m.content);
    if (!say.trim() && cards.length === 0) return;
    const prev = out[out.length - 1];
    // A reply that ended in a question is finished. What came after the answer is a new one.
    if (prev?.role === 'assistant' && !prev.cards?.some((c) => c.type === 'approval')) {
      prev.content = [prev.content, say].filter((s) => s.trim()).join('\n\n');
      if (cards.length > 0) prev.cards = [...(prev.cards ?? []), ...cards];
      if (chips.length > 0) prev.chips = chips;
      return;
    }
    out.push({
      ...base,
      role: 'assistant',
      content: say,
      ...(cards.length > 0 ? { cards } : {}),
      ...(chips.length > 0 ? { chips } : {}),
    });
  });
  return out;
}

/** Made images live only on this device, so they are carried over with the prompt that asked for them. */
const onlyHere = (messages: ChatMessage[]): ChatMessage[] =>
  messages.filter((m, i) => m.localOnly || m.generatedImage || messages[i + 1]?.generatedImage);

export function withServerMessages(local: ChatThread | undefined, detail: ServerThreadDetail): ChatMessage[] {
  return [...toChatMessages(detail), ...onlyHere(local?.messages ?? [])].sort((a, b) => a.timestamp - b.timestamp);
}

const hasUserMessage = (t: ChatThread) => t.messages.some((m) => m.role === 'user');

/**
 * Brings the chats on this device in line with the server's without losing what only this device has.
 * `serverIds` maps a chat's id here to its id on the server.
 */
export function mergeThreads(input: {
  local: ChatThread[];
  summaries: ServerThreadSummary[];
  details: ServerThreadDetail[];
  serverIds: Record<string, string>;
  /** The open chat, kept even while it is still empty. */
  activeId?: string;
}): ChatThread[] {
  const { local, summaries, details, serverIds, activeId } = input;
  const byServerId = new Map(local.map((t) => [serverIds[t.id] ?? t.id, t]));
  const detailById = new Map(details.map((d) => [d.id, d]));

  const fromServer = summaries.map((s): ChatThread => {
    const here = byServerId.get(s.id);
    const detail = detailById.get(s.id);
    const base = { id: here?.id ?? s.id, title: s.title, updatedAt: s.updated_at };
    if (detail) return { ...base, messages: withServerMessages(here, detail) };
    if (here && !here.unloaded) return { ...here, ...base };
    return { ...base, messages: [], unloaded: true };
  });

  const known = new Set(summaries.map((s) => s.id));
  // Never sent to the server. One the server used to have was deleted on another device.
  const keep = local.filter((t) => {
    if (known.has(serverIds[t.id] ?? t.id)) return false;
    if (serverIds[t.id]) return false;
    return hasUserMessage(t) || (t.id === activeId && t.messages[0]?.id !== 'msg-welcome');
  });
  return [...fromServer, ...keep].sort((a, b) => b.updatedAt - a.updatedAt);
}
