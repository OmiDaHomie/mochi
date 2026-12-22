import { describe, expect, it } from 'vitest';
import { isMuseReply, parseMuseReply } from './cardProtocol';
import { buildSystemPrompt } from './persona';

describe('parseMuseReply', () => {
  it('parses valid MuseReply JSON with multiple card types and caps chips at 3', () => {
    const raw = JSON.stringify({
      say: 'I mapped a quiet morning in Lisbon.',
      cards: [
        {
          type: 'timeline',
          title: 'Lisbon Morning',
          stops: [{ label: 'Coffee Lab', time: '9:00 AM', note: 'Window seat' }],
        },
        {
          type: 'places',
          title: 'Cafes',
          items: [{ name: 'Fabrica', rating: 4.7, hours: '8:30-18:00', distance: '5 min' }],
        },
        {
          type: 'checklist',
          title: 'Pack',
          items: [{ text: 'Sunglasses', done: false }],
        },
        {
          type: 'summary',
          title: 'Budget',
          rows: [{ label: 'Coffee', value: '€8' }],
        },
        {
          type: 'comparison',
          title: 'Areas',
          columns: ['Principe Real', 'Alfama'],
          rows: [{ label: 'Hills', values: ['Mild', 'Steep'] }],
        },
        {
          type: 'image',
          url: 'https://example.com/lisbon.png',
          prompt: 'Pastel Lisbon',
        },
        {
          type: 'approval',
          id: 'appr-1',
          action: 'Book table',
          detail: 'Saturday 7:30 PM for 2',
        },
        {
          type: 'task-progress',
          id: 'task-1',
          title: 'Preparing itinerary',
          steps: [
            { text: 'Check hours', status: 'done' },
            { text: 'Sort route', status: 'running' },
          ],
        },
      ],
      chips: ['Save checklist', 'Add lunch', 'Check weather', 'Fourth chip dropped'],
    });

    const parsed = parseMuseReply(raw);
    expect(parsed.say).toBe('I mapped a quiet morning in Lisbon.');
    expect(parsed.cards).toHaveLength(8);
    expect(parsed.chips).toEqual(['Save checklist', 'Add lunch', 'Check weather']);
    expect(isMuseReply(parsed)).toBe(true);
  });

  it('strips markdown code fences before parsing', () => {
    const raw = [
      '```json',
      JSON.stringify({
        say: 'All set for Kyoto.',
        cards: [{ type: 'checklist', title: 'Prep', items: [{ text: 'JR Pass' }] }],
        chips: ['Save to Tasks', 'Show map'],
      }),
      '```',
    ].join('\n');

    const parsed = parseMuseReply(raw);
    expect(parsed.say).toBe('All set for Kyoto.');
    expect(parsed.cards).toHaveLength(1);
    expect(parsed.chips).toEqual(['Save to Tasks', 'Show map']);
  });

  it('drops invalid cards while preserving valid ones', () => {
    const raw = JSON.stringify({
      say: 'Here is what I found.',
      cards: [
        { type: 'unknown-card', title: 'Nope' },
        { type: 'timeline', title: 'Empty stops', stops: [] },
        { type: 'approval', id: 'a1', action: 'Missing detail' },
        { type: 'summary', title: 'Valid', rows: [{ label: 'GPU', value: 'RTX 4090' }] },
      ],
      chips: ['Next step'],
    });

    const parsed = parseMuseReply(raw);
    expect(parsed.cards).toEqual([
      { type: 'summary', title: 'Valid', rows: [{ label: 'GPU', value: 'RTX 4090' }] },
    ]);
    expect(isMuseReply(parsed)).toBe(true);
  });

  it('falls back cleanly on garbage or non-MuseReply JSON', () => {
    const garbage = 'Just a plain text reply without JSON.';
    expect(parseMuseReply(garbage)).toEqual({
      say: garbage,
      cards: [],
      chips: [],
    });

    const missingSay = JSON.stringify({ cards: [], chips: ['Hi'] });
    expect(parseMuseReply(missingSay)).toEqual({
      say: missingSay,
      cards: [],
      chips: [],
    });
    expect(isMuseReply({ say: 'ok', cards: [], chips: ['1', '2', '3', '4'] })).toBe(false);
  });
});

describe('buildSystemPrompt', () => {
  it('embeds brand name, optional memory, JSON-only rule, and an example', () => {
    const prompt = buildSystemPrompt('Mochi', ['Prefers quiet cafes', 'Lives in Lisbon']);
    expect(prompt).toContain('You are Mochi');
    expect(prompt).toContain('Prefers quiet cafes');
    expect(prompt).toContain('NEVER use Markdown bullet lists');
    expect(prompt).toContain('Example:');
  });
});
