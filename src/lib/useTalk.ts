import { useCallback, useEffect, useRef, useState } from 'react';
import { serverHeaders, serverUrl } from './agentClient';

/** The recorder stops listening after 60 seconds, so what was said is sent just before that. */
const LONGEST_MS = 58_000;

export type TalkState = 'off' | 'starting' | 'listening' | 'writing';

interface TalkOptions {
  url: string;
  token: string;
  onWords: (text: string) => void;
  onProblem: (message: string) => void;
}

/** One press records through the PC's microphone, the next one hands over the words. */
export function useTalk({ url, token, onWords, onProblem }: TalkOptions) {
  const [state, setState] = useState<TalkState>('off');
  /** Goes up with every press, so an answer that arrives after a cancel is ignored. */
  const turn = useRef(0);
  const latest = useRef({ url, token, onWords, onProblem });
  useEffect(() => {
    latest.current = { url, token, onWords, onProblem };
  });

  const call = useCallback(async (action: 'start' | 'stop' | 'cancel', body: object = {}) => {
    const res = await fetch(`${serverUrl(latest.current.url)}/pc/voice/${action}`, {
      method: 'POST',
      headers: serverHeaders(latest.current.token, true),
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; text?: string; error?: string };
    if (!res.ok || !data.ok) throw new Error(data.error ?? 'The microphone did not work.');
    return data;
  }, []);

  /** Runs one step. Its outcome only counts if nothing else was pressed meanwhile. */
  const step = useCallback(async (during: TalkState, work: () => Promise<void>) => {
    const mine = ++turn.current;
    setState(during);
    try {
      await work();
      return turn.current === mine;
    } catch (e) {
      if (turn.current !== mine) return false;
      setState('off');
      latest.current.onProblem(e instanceof TypeError ? 'Could not reach Mochi on this PC.' : (e as Error).message);
      return false;
    }
  }, []);

  const start = useCallback(async () => {
    if (await step('starting', async () => void (await call('start')))) setState('listening');
  }, [call, step]);

  const send = useCallback(async () => {
    let words = '';
    const done = await step('writing', async () => {
      words = (await call('stop', { textOnly: true })).text ?? '';
    });
    if (!done) return;
    setState('off');
    latest.current.onWords(words);
  }, [call, step]);

  const cancel = useCallback(() => {
    turn.current++;
    setState('off');
    void call('cancel').catch(() => {});
  }, [call]);

  useEffect(() => {
    if (state !== 'listening') return;
    const timer = setTimeout(() => void send(), LONGEST_MS);
    return () => clearTimeout(timer);
  }, [state, send]);

  // Leaving the chat must never leave the microphone on.
  const active = useRef(false);
  useEffect(() => {
    active.current = state === 'starting' || state === 'listening';
  }, [state]);
  useEffect(() => () => void (active.current && cancel()), [cancel]);

  return { state, start, send, cancel };
}
