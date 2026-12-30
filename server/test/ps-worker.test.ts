import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createPsRunner } from '../src/pc/psWorker.ts';

/** Windows has its own PowerShell. Elsewhere, `pwsh` runs the same worker if it is installed, as on GitHub's Linux machines. */
const exe = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
const installed = process.platform === 'win32' || spawnSync(exe, ['-v']).status === 0;

describe.runIf(installed)('the PowerShell process that stays open', { timeout: 60_000 }, () => {
  const { run, stop } = createPsRunner({ exe });
  afterAll(stop);
  const pid = () => run('$PID');

  it('uses one process for every script and answers in order', async () => {
    const first = await pid();
    expect(await Promise.all([run('Start-Sleep -Milliseconds 200; 1'), run('2'), pid()])).toEqual(['1', '2', first]);
  });

  it('keeps accents, quotes and line breaks, and forgets private values', async () => {
    const text = 'Șterge "fișierul" $HOME `n\nîn România 日本';
    expect(await run('$env:MOCHI_T', { env: { MOCHI_T: text } })).toBe(text);
    expect(await run('"[$env:MOCHI_T]"')).toBe('[]');
    expect(await run('$secret = 5; $secret')).toBe('5');
    expect(await run('"[$secret]"')).toBe('[]');
  });

  it('reports a failed script and carries on', async () => {
    const before = await pid();
    await expect(run('throw "Window not found"')).rejects.toThrow('Window not found');
    await expect(run('Get-Item no-such-file-here')).rejects.toThrow();
    expect(await run("Write-Output 'closed'; return; 'more'")).toBe('closed');
    expect(await pid()).toBe(before);
  });

  it('ends a script that hangs or is stopped, then starts again', async () => {
    const before = await pid();
    await expect(run('Start-Sleep 30', { timeoutMs: 300 })).rejects.toThrow('too long');
    const second = await pid();
    expect(second).not.toBe(before);

    const kill = new AbortController();
    const hanging = run('Start-Sleep 30', { signal: kill.signal });
    const waiting = run('"never runs"', { signal: kill.signal });
    const ends = Promise.all([expect(hanging).rejects.toThrow('Stopped'), expect(waiting).rejects.toThrow()]);
    setTimeout(() => kill.abort(), 300);
    await ends;
    expect(await pid()).not.toBe(second);
  });

  it('survives a script that exits, and closes when idle', async () => {
    await expect(run('exit 0')).rejects.toThrow('closed');
    expect(await run('"back"')).toBe('back');

    const short = createPsRunner({ exe, idleMs: 100 });
    const first = await short.run('$PID');
    await new Promise((r) => setTimeout(r, 600));
    expect(await short.run('$PID')).not.toBe(first);
    short.stop();
  });
});

it('says so when PowerShell is missing', async () => {
  const { run } = createPsRunner({ exe: 'no-such-powershell' });
  await expect(run('1')).rejects.toThrow();
});
