import { runChat, type AgentDeps } from './agent.ts';
import { triggerKillSwitch } from './pc/safety.ts';

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id?: number;
    chat: { id: number | string };
    text?: string;
  };
}

export interface TelegramDeps extends AgentDeps {
  fetchFn?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export function isTelegramConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.TELEGRAM_BOT_TOKEN?.trim() && env.TELEGRAM_ALLOWED_CHAT_ID?.trim());
}

async function sendTelegramMessage(
  token: string,
  chatId: string | number,
  text: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  if (!token || !text.trim()) return;
  await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000) }),
  });
}

export async function handleTelegramUpdate(
  update: TelegramUpdate,
  deps: TelegramDeps,
): Promise<{ handled: boolean; action: 'ignored' | 'killed' | 'replied' | 'paused' | 'error'; reason?: string }> {
  const env = deps.env ?? process.env;
  const fetchFn = deps.fetchFn ?? fetch;
  const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? '';
  const allowedChatId = env.TELEGRAM_ALLOWED_CHAT_ID?.trim() ?? '';

  const msg = update.message;
  const text = msg?.text?.trim();
  if (!msg || !text) {
    return { handled: false, action: 'ignored', reason: 'no text message' };
  }
  if (!allowedChatId || String(msg.chat.id) !== allowedChatId) {
    return { handled: false, action: 'ignored', reason: 'unauthorized chat_id' };
  }

  if (text === '/kill' || text.startsWith('/kill ')) {
    triggerKillSwitch();
    if (token) {
      await sendTelegramMessage(token, msg.chat.id, 'Kill switch activated. PC actions stopped.', fetchFn).catch(() => {});
    }
    return { handled: true, action: 'killed' };
  }

  let sayText = '';
  let pausedDetail = '';
  try {
    const result = await runChat(
      deps,
      { threadId: `telegram-${msg.chat.id}`, text, source: 'text' },
      (e) => {
        if (e.event === 'say') sayText += e.data.text;
        else if (e.event === 'card' && e.data.type === 'approval') {
          pausedDetail = `Approval required (${e.data.action}): ${e.data.detail}`;
        }
      },
    );
    const reply =
      result.status === 'paused'
        ? pausedDetail || sayText || 'Approval required in Mochi.'
        : (result.status === 'complete' && result.reply.say) || sayText || 'Done.';
    if (token && reply) {
      await sendTelegramMessage(token, msg.chat.id, reply, fetchFn);
    }
    return { handled: true, action: result.status === 'paused' ? 'paused' : 'replied' };
  } catch (e) {
    const errMsg = (e as Error).message;
    if (token) {
      await sendTelegramMessage(token, msg.chat.id, `Error: ${errMsg}`, fetchFn).catch(() => {});
    }
    return { handled: true, action: 'error', reason: errMsg };
  }
}

export function startTelegramPolling(deps: TelegramDeps): () => void {
  const env = deps.env ?? process.env;
  if (!isTelegramConfigured(env)) {
    return () => {};
  }
  const token = env.TELEGRAM_BOT_TOKEN!.trim();
  const fetchFn = deps.fetchFn ?? fetch;
  let stopped = false;
  let offset = 0;
  let abortController = new AbortController();

  const poll = async () => {
    while (!stopped) {
      try {
        abortController = new AbortController();
        const url = `https://api.telegram.org/bot${token}/getUpdates?offset=${offset}&timeout=25`;
        const res = await fetchFn(url, { signal: abortController.signal });
        if (!res.ok) {
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        const data = (await res.json()) as { ok?: boolean; result?: TelegramUpdate[] };
        for (const u of data.result ?? []) {
          offset = Math.max(offset, u.update_id + 1);
          await handleTelegramUpdate(u, deps);
        }
      } catch {
        if (!stopped) await new Promise((r) => setTimeout(r, 3000));
      }
    }
  };

  void poll();
  return () => {
    stopped = true;
    abortController.abort();
  };
}
