/** Replies being written right now, so the stop button can end the work and not only the text on screen. */
const runs = new Map<string, AbortController>();

export function startRun(id?: string): { signal: AbortSignal; end: () => void } {
  const key = id || crypto.randomUUID();
  const controller = new AbortController();
  runs.set(key, controller);
  return {
    signal: controller.signal,
    end: () => {
      if (runs.get(key) === controller) runs.delete(key);
    },
  };
}

/** Stops one run, or every run when no id is given. */
export function stopRuns(id?: string): number {
  const targets = id ? [runs.get(id)].filter((c) => c !== undefined) : [...runs.values()];
  for (const c of targets) c.abort();
  return targets.length;
}
