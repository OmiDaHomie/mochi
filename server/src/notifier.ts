export interface NtfyAction {
  action: 'http' | 'view';
  label: string;
  url: string;
  method?: string;
  clear?: boolean;
}

export interface NtfyNotificationInput {
  serverUrl?: string;
  topic?: string;
  title: string;
  message: string;
  actions?: NtfyAction[];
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

export function buildProactiveActions(publicBaseUrl: string, actionId: string, threadId: string): NtfyAction[] {
  const base = publicBaseUrl.replace(/\/+$/, '');
  return [
    {
      action: 'http',
      label: 'Approve Reschedule',
      url: `${base}/api/actions/${encodeURIComponent(actionId)}/execute`,
      method: 'POST',
      clear: true,
    },
    {
      action: 'view',
      label: 'Open in Mochi',
      url: `${base}/?thread=${encodeURIComponent(threadId)}`,
    },
  ];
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
    ...(input.actions?.length ? { actions: input.actions } : {}),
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
