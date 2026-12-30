import { mkdtempSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const { createRestartPolicy, lastProblem, openServerLog } = createRequire(import.meta.url)('./serverGuard.cjs');

describe('server guard', () => {
  it('restarts after a crash, gives up after several in a row, and forgets old ones', () => {
    let now = 0;
    const policy = createRestartPolicy({ max: 3, windowMs: 1000, now: () => now });
    expect([policy.next(), policy.next(), policy.next(), policy.next()]).toEqual([1000, 2000, 3000, null]);
    now = 5000;
    expect(policy.next()).toBe(1000);
    policy.reset();
    expect(policy.next()).toBe(1000);
  });

  it('keeps what the server said, and finds the error of the latest run', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mochi-log-')), 'logs', 'server.log');
    expect(lastProblem(file)).toBe('');
    for (const text of ['TypeError: old problem\n', 'Mochi server on http\nError: listen EADDRINUSE 8787\n    at x\n']) {
      const log = openServerLog(file);
      writeSync(log.fd, text);
      log.close();
    }
    expect(lastProblem(file)).toBe('Error: listen EADDRINUSE 8787');
    expect(readFileSync(file, 'utf8')).toContain('old problem');
    openServerLog(file).close();
    expect(lastProblem(file)).toBe('');
  });

  it('starts a new file when the log gets big', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mochi-log-')), 'server.log');
    writeFileSync(file, 'x'.repeat(1_000_001));
    openServerLog(file).close();
    expect(readFileSync(file, 'utf8').length).toBeLessThan(200);
    expect(readFileSync(`${file}.old`, 'utf8')).toHaveLength(1_000_001);
  });
});
