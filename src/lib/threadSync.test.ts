import { describe, expect, it } from 'vitest';
import type { ChatMessage, ChatThread } from '../types';
import type { ServerThreadDetail } from './agentClient';
import { mergeThreads, toChatMessages } from './threadSync';

const msg = (id: string, role: 'user' | 'assistant', content: string, timestamp: number, more: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role, content, timestamp, ...more,
});
const chat = (id: string, messages: ChatMessage[], updatedAt = 1): ChatThread => ({ id, title: id, updatedAt, messages });
const summary = (id: string, updated_at = 5) => ({ id, title: id, created_at: 1, updated_at });
const say = (text: string, cards: unknown[] = []) => JSON.stringify({ say: text, cards, chips: [] });
const detail = (id: string, messages: ServerThreadDetail['messages']): ServerThreadDetail => ({ ...summary(id), messages });

describe('toChatMessages', () => {
  it('shows photos again and joins the steps of one reply', () => {
    const out = toChatMessages(
      detail('s', [
        { role: 'user', content: 'What is this?', images: ['iVBORabc', '/9j/abc'], created_at: 1 },
        { role: 'assistant', content: 'Let me look.', created_at: 2 },
        { role: 'tool', content: '{}', created_at: 3 },
        { role: 'assistant', content: '', created_at: 4 },
        { role: 'assistant', content: say('A cat.'), created_at: 5 },
      ]),
    );
    expect(out).toHaveLength(2);
    expect(out[0].images).toEqual(['data:image/png;base64,iVBORabc', 'data:image/jpeg;base64,/9j/abc']);
    expect(out[1].content).toBe('Let me look.\n\nA cat.');
  });

  it('keeps what came after an answered question in its own bubble', () => {
    const card = { type: 'approval', id: 'a1', action: 'Type', detail: 'milk', decided: 'approved' };
    const out = toChatMessages(
      detail('s', [
        { role: 'user', content: 'Type milk', created_at: 1 },
        { role: 'assistant', content: say('Shall I?', [card]), created_at: 2 },
        { role: 'assistant', content: say('Done.'), created_at: 3 },
      ]),
    );
    expect(out.map((m) => m.content)).toEqual(['Type milk', 'Shall I?', 'Done.']);
    expect(out[1].cards).toEqual([card]);
  });
});

describe('mergeThreads', () => {
  const run = (local: ChatThread[], ids: string[], details: ServerThreadDetail[] = [], serverIds: Record<string, string> = {}, activeId?: string) =>
    mergeThreads({ local, summaries: ids.map((id) => summary(id)), details, serverIds, activeId });

  it('keeps chats that never reached the server, and made images inside ones that did', () => {
    const image = msg('i', 'assistant', '', 3, { generatedImage: { url: 'x' } as ChatMessage['generatedImage'] });
    const local = [
      chat('only-here', [msg('1', 'user', '/imagine a cat', 1), image]),
      chat('here', [msg('1', 'user', 'hi', 1), msg('2', 'user', '/imagine a dog', 2), image]),
    ];
    const merged = run(local, ['s1'], [detail('s1', [{ role: 'user', content: 'hi', created_at: 1 }, { role: 'assistant', content: 'Hello', created_at: 4 }])], { here: 's1' });
    expect(merged.map((t) => t.id).sort()).toEqual(['here', 'only-here']);
    expect(merged.find((t) => t.id === 'here')?.messages.map((m) => m.content || 'image')).toEqual(['hi', '/imagine a dog', 'image', 'Hello']);
  });

  it('lists every chat, and marks the ones it has not fetched', () => {
    const merged = run([], ['s1', 's2'], [detail('s1', [{ role: 'user', content: 'hi' }])]);
    expect(merged.map((t) => [t.id, Boolean(t.unloaded)])).toEqual([['s1', false], ['s2', true]]);
  });

  it('drops a chat that was deleted on another device', () => {
    expect(run([chat('gone', [msg('1', 'user', 'hi', 1)])], ['s1'], [], { gone: 's0' }).map((t) => t.id)).toEqual(['s1']);
  });

  it('keeps the new chat someone just opened, but not the untouched welcome', () => {
    const local = [chat('new', []), chat('welcome', [msg('msg-welcome', 'assistant', 'Hi', 1)])];
    expect(run(local, ['s1'], [], {}, 'new').map((t) => t.id)).toEqual(['s1', 'new']);
    expect(run(local, ['s1'], [], {}, 'welcome').map((t) => t.id)).toEqual(['s1']);
  });
});
