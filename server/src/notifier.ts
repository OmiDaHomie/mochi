import { emitOverlay } from './pc/overlayBus.ts';

export interface NtfyNotificationInput {
  serverUrl?: string;
  topic?: string;
  title: string;
  message: string;
  fetchFn?: typeof fetch;
}

export interface NtfyResult {
  sent: boolean;
  reason?: string;
  status?: number;
}

export function isNtfyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.NTFY_TOPIC?.trim());
}

/** Shows a notification on the PC and in any open Mochi, and sends it to the phone through ntfy when that is set up. */
export async function notifyPerson(input: NtfyNotificationInput): Promise<NtfyResult> {
  emitOverlay({ kind: 'notify', title: input.title, message: input.message });
  return sendNtfyNotification(input);
}

export async function sendNtfyNotification(input: NtfyNotificationInput): Promise<NtfyResult> {
  const topic = (input.topic ?? process.env.NTFY_TOPIC ?? '').trim();
  if (!topic) {
    return { sent: false, reason: 'NTFY_TOPIC is not set' };
  }
  const serverUrl = (input.serverUrl ?? process.env.NTFY_URL ?? 'https://ntfy.sh').replace(/\/+$/, '');
  const fetchFn = input.fetchFn ?? fetch;
  const payload = {
    topic,
    title: input.title,
    message: input.message,
  };

  try {
    const res = await fetchFn(serverUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      return { sent: false, status: res.status, reason: `ntfy HTTP ${res.status}` };
    }
    return { sent: true, status: res.status };
  } catch (e) {
    return { sent: false, reason: (e as Error).message };
  }
}
