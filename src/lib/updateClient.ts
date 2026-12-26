export interface UpdateCommit {
  sha: string;
  subject: string;
}

export interface UpdateStatus {
  supported: boolean;
  canUpdate: boolean;
  reason?: string;
  behind: number;
  current?: { sha: string; date: string; subject: string };
  latest?: { sha: string; date: string; subject: string };
  commits: UpdateCommit[];
  lastResult: { ok: boolean; message: string; finishedAt: number } | null;
}

async function call<T>(base: string, token: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base.trim().replace(/\/+$/, '')}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

/** What is installed and how the last update went. Stays on this PC. */
export const getUpdateStatus = (base: string, token: string) => call<UpdateStatus>(base, token, '/update/status');

/** Asks the git remote for new commits. */
export const checkForUpdate = (base: string, token: string) => call<UpdateStatus>(base, token, '/update/check', {});

export const applyUpdate = (base: string, token: string, desktopPid?: number) =>
  call<{ ok: boolean; restarting: 'desktop' | 'server' }>(base, token, '/update/apply', { desktopPid });

/** Resolves once Mochi is back with a newer result than `since`, or null after `timeoutMs`. */
export async function waitForUpdateResult(
  base: string,
  token: string,
  since: number,
  timeoutMs = 15 * 60_000,
  everyMs = 2000,
): Promise<UpdateStatus | null> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, everyMs));
    const status = await getUpdateStatus(base, token).catch(() => null);
    if (status?.lastResult && status.lastResult.finishedAt > since) return status;
  }
  return null;
}
