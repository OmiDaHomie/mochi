import { describe, expect, it } from 'vitest';
import { resumeApproval, runChat, visibleWindow, MAX_TOOL_STEPS, type AgentEvent, type ReplyTiming } from '../src/agent.ts';
import { openDb, type StoredMessage } from '../src/db.ts';
import type { ChatFn, ChatRequest } from '../src/ollama.ts';
import { createReminder, deleteReminderByQuery, listReminders } from '../src/reminders.ts';

/** Mock Ollama: returns scripted assistant messages in order and records requests. */
function mockChat(script: Array<Partial<StoredMessage>>) {
  const calls: ChatRequest[] = [];
  const chat: ChatFn = async (req) => {
    calls.push(structuredClone({ messages: req.messages, tools: req.tools }));
    const next = script.shift();
    if (!next) throw new Error('mock ran out of responses');
    return { role: 'assistant', content: '', ...next };
  };
  return { chat, calls };
}

const call = (name: string, args: Record<string, unknown>) => ({ function: { name, arguments: args } });
const FINAL = JSON.stringify({
  say: 'Booked a quiet table for two at 8pm.',
  cards: [{ type: 'summary', title: 'Booking', rows: [{ label: 'Time', value: '8pm' }] }],
  chips: ['Add to calendar', 'Find dessert'],
});

describe('reusing what the model has read', () => {
  it('keeps the rules and earlier messages identical, with the clock only on the newest message', async () => {
    const db = openDb(':memory:');
    const { chat, calls } = mockChat([{ tool_calls: [call('list_reminders', {})] }, { content: 'None.' }, { content: 'Sure.' }]);
    const first = await runChat({ db, chat }, { text: 'Any reminders?' }, () => {});
    await runChat({ db, chat }, { text: 'Thanks', threadId: first.threadId }, () => {});
    const [ask, afterTool, next] = calls.map((c) => c.messages);
    expect(ask[0].content).not.toContain('[Now: 2');
    expect(ask[0]).toEqual(next[0]);
    expect(ask[1].content).toMatch(/^\[Now: .+\]\n\nAny reminders\?$/);
    expect(afterTool.slice(0, 2)).toEqual(ask);
    expect(next[1].content).toBe('Any reminders?');
    expect(next.at(-1)!.content).toMatch(/^\[Now: .+\]\n\nThanks$/);
  });

  it('moves the visible window in steps and never shows more than 30 messages', () => {
    const ids = (n: number) => visibleWindow(Array.from({ length: n }, (_, i) => i));
    expect(ids(30)).toHaveLength(30);
    for (let n = 31; n <= 40; n++) expect(ids(n)[0]).toBe(10);
    for (let n = 1; n < 90; n++) {
      expect(ids(n).at(-1)).toBe(n - 1);
      expect(ids(n).length).toBeGreaterThanOrEqual(Math.min(n, 21));
      expect(ids(n).length).toBeLessThanOrEqual(30);
    }
  });

  it('reports waking up and timings, without message text', async () => {
    const timings: ReplyTiming[] = [];
    const events: AgentEvent[] = [];
    const chat: ChatFn = async (req) => {
      req.onWaking?.();
      req.onStats?.({ loadMs: 1200 });
      req.onStats?.({ tokensRead: 40, tokensReused: 4000 });
      return { role: 'assistant', content: 'Secret tea.' };
    };
    await runChat({ db: openDb(':memory:'), chat, onReply: (t) => timings.push(t) }, { text: 'Tea?' }, (e) => events.push(e));
    expect(events.filter((e) => e.event === 'status').map((e) => e.data)).toEqual([{ state: 'waking' }, { state: 'thinking' }]);
    expect(timings).toEqual([
      { firstWordMs: expect.any(Number), totalMs: expect.any(Number), loadMs: 1200, modelCalls: 1, tokensRead: 40, tokensReused: 4000 },
    ]);
  });
});

describe('agent loop', () => {
  it('runs a tool, pauses on approval, then resumes to a card reply', async () => {
    const db = openDb(':memory:');
    const { chat, calls } = mockChat([
      { tool_calls: [call('remember', { key: 'diet', value: 'vegetarian' })] },
      { content: 'Checking with you first.', tool_calls: [call('request_approval', { action: 'Book table', detail: 'Lumi, 2 people, 8pm' })] },
      { content: FINAL },
    ]);
    const events: AgentEvent[] = [];

    const paused = await runChat({ db, chat }, { text: 'Book us a veggie dinner tonight' }, (e) => events.push(e));
    expect(paused.status).toBe('paused');
    if (paused.status !== 'paused') return;
    expect(db.prepare('SELECT value FROM memory WHERE key = ?').get('diet')).toEqual({ value: 'vegetarian' });
    expect(db.prepare('SELECT status FROM approvals WHERE id = ?').get(paused.approvalId)).toEqual({ status: 'pending' });
    expect(events.map((e) => e.event)).toEqual(['say', 'card', 'done']);
    expect(events[1].data).toMatchObject({ type: 'approval', id: paused.approvalId, action: 'Book table' });
    expect(calls).toHaveLength(2);

    events.length = 0;
    const done = await resumeApproval({ db, chat }, paused.approvalId, true, (e) => events.push(e));
    expect(done).toMatchObject({ status: 'complete', quality: 'valid', threadId: paused.threadId });
    expect(db.prepare('SELECT status FROM approvals WHERE id = ?').get(paused.approvalId)).toEqual({ status: 'approved' });
    expect(events.map((e) => e.event)).toEqual(['say', 'card', 'chips', 'done']);

    // The resumed request carries the approval result and the remembered preference.
    const last = calls[2].messages;
    expect(last[0].content).toContain('diet: vegetarian');
    expect(last.at(-1)).toMatchObject({ role: 'tool', tool_name: 'request_approval' });
    expect(JSON.parse(last.at(-1)!.content)).toMatchObject({ approved: true });

    await expect(resumeApproval({ db, chat }, paused.approvalId, true, () => {})).rejects.toThrow(/already approved/);
  });

  it('tells the model when the user declines', async () => {
    const db = openDb(':memory:');
    const { chat, calls } = mockChat([
      { tool_calls: [call('request_approval', { action: 'Send email', detail: 'to Ana' })] },
      { content: FINAL },
    ]);
    const paused = await runChat({ db, chat }, { text: 'email Ana' }, () => {});
    if (paused.status !== 'paused') throw new Error('expected pause');
    await resumeApproval({ db, chat }, paused.approvalId, false, () => {});
    expect(JSON.parse(calls[1].messages.at(-1)!.content)).toMatchObject({ approved: false });
  });

  it('streams plain text replies token-by-token and emits cards via emit_card tool', async () => {
    const db = openDb(':memory:');
    const events: AgentEvent[] = [];
    let turn = 0;
    const streamChat: ChatFn = async ({ onToken }) => {
      turn++;
      if (turn === 1) {
        return {
          role: 'assistant',
          content: '',
          tool_calls: [
            call('emit_card', {
              card: { type: 'checklist', title: 'Morning', items: [{ text: 'Coffee' }] },
              chips: ['Add milk', 'Done'],
            }),
          ],
        };
      }
      onToken?.('All set ');
      onToken?.('for your morning!');
      return { role: 'assistant', content: 'All set for your morning!' };
    };

    const r = await runChat({ db, chat: streamChat }, { text: 'morning checklist' }, (e) => events.push(e));
    expect(r).toMatchObject({
      status: 'complete',
      reply: {
        say: 'All set for your morning!',
        cards: [{ type: 'checklist', title: 'Morning' }],
        chips: ['Add milk', 'Done'],
      },
    });
    expect(events.filter((e) => e.event === 'say').map((e) => (e.data as { text: string }).text)).toEqual([
      'All set ',
      'for your morning!',
    ]);
  });

  it(`stops offering tools after ${MAX_TOOL_STEPS} steps`, async () => {
    const db = openDb(':memory:');
    const script = Array.from({ length: MAX_TOOL_STEPS }, (_, i) => ({ tool_calls: [call('add_task', { title: `t${i}` })] }));
    const { chat, calls } = mockChat([...script, { content: FINAL }]);
    const r = await runChat({ db, chat }, { text: 'loop' }, () => {});
    expect(r.status).toBe('complete');
    expect(calls.map((c) => c.tools)).toEqual([...Array(MAX_TOOL_STEPS).fill(true), false]);
    // The model is told to answer, only on the last step.
    expect(calls.map((c) => c.messages.at(-1)!.content.includes('no more tools'))).toEqual([...Array(MAX_TOOL_STEPS).fill(false), true]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM workspace_tasks').get()).toEqual({ n: MAX_TOOL_STEPS });
  });

  it.each([
    ['only a tool call', ['<tool_', 'call>\n<function=browser_open>', '\n<parameter=url>'], '', "I couldn't finish that one. Could you ask it another way?"],
    ['words before a tool call', ['She is ', 'solid.\n<', 'function=browser_open>', '<parameter=url>'], 'She is solid.', 'She is solid.'],
    ['a normal "<"', ['5 <', ' 6, and I <', '3 tea <'], '5 < 6, and I <3 tea <', '5 < 6, and I <3 tea <'],
  ])('never shows a tool call written as text: %s', async (_name, deltas, streamed, say) => {
    const db = openDb(':memory:');
    const events: AgentEvent[] = [];
    const chat: ChatFn = async ({ onToken }) => {
      for (const d of deltas) onToken?.(d);
      return { role: 'assistant', content: deltas.join('') };
    };
    const r = await runChat({ db, chat }, { text: 'is she any good?' }, (e) => events.push(e));
    expect(r).toMatchObject({ status: 'complete', reply: { say } });
    const shown = events.filter((e) => e.event === 'say').map((e) => (e.data as { text: string }).text).join('');
    expect(shown.trim()).toBe(streamed || say);
  });

  it('answers after two pages it could not read, instead of trying more', async () => {
    const db = openDb(':memory:');
    const open = { tool_calls: [call('browser_open', { url: 'https://paypal.com' })] };
    const { chat, calls } = mockChat([open, open, { content: "I couldn't confirm that." }]);
    const r = await runChat({ db, chat }, { text: 'is she any good? See https://paypal.com' }, () => {});
    expect(r).toMatchObject({ status: 'complete', reply: { say: "I couldn't confirm that." } });
    expect(calls.map((c) => c.tools)).toEqual([true, true, false]);
  });

  it('extracts say from JSON with stray trailing quote or truncation without leaking raw JSON', async () => {
    const db = openDb(':memory:');
    const { chat: trailingQuote } = mockChat([{ content: '{"say":"Hey. What\'s up?","cards":[],"chips":[]}"' }]);
    const r1 = await runChat({ db, chat: trailingQuote }, { text: 'Hi mochi' }, () => {});
    expect(r1).toMatchObject({ status: 'complete', reply: { say: "Hey. What's up?", cards: [], chips: [] } });

    const { chat: truncated } = mockChat([{ content: '{"say":"Just keeping things tidy.","cards":[{' }]);
    const r2 = await runChat({ db, chat: truncated }, { text: 'whats up' }, () => {});
    expect(r2).toMatchObject({ status: 'complete', reply: { say: 'Just keeping things tidy.', cards: [], chips: [] } });
  });

  it('deletes a reminder by title substring via deleteReminderByQuery', () => {
    const db = openDb(':memory:');
    createReminder(db, { title: 'Call dentist at 3pm', trigger_at: Date.now() + 60_000 });
    createReminder(db, { title: 'Water the plants', trigger_at: Date.now() + 120_000 });

    const res = deleteReminderByQuery(db, 'dentist');
    expect(res.deleted).toBe(1);
    const remaining = listReminders(db);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].title).toBe('Water the plants');
  });

  it('handles plain text history cleanly without leaking raw JSON across turns', async () => {
    const db = openDb(':memory:');
    const { chat, calls } = mockChat([
      { content: 'Morning! Ready when you are.' },
      { content: 'Sure, what is on your mind?' },
    ]);

    const r1 = await runChat({ db, chat }, { text: 'Hey Mochi' }, () => {});
    expect(r1).toMatchObject({ status: 'complete', reply: { say: 'Morning! Ready when you are.' } });

    const r2 = await runChat({ db, chat }, { text: 'Can we plan today?', threadId: r1.threadId }, () => {});
    expect(r2).toMatchObject({ status: 'complete', reply: { say: 'Sure, what is on your mind?' } });
    expect(r2.status === 'complete' ? r2.reply.say : '').not.toContain('{"say":');
    expect(calls[1].messages.some((m) => m.role === 'assistant' && m.content.includes('Morning! Ready when you are.'))).toBe(true);
  });
});
