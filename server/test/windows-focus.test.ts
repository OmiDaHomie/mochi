import { afterAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readClipboard, writeClipboard } from '../src/pc/desktopFiles.ts';
import { gameInFront } from '../src/gameWatch.ts';
import { runPowerShell } from '../src/pc/psWorker.ts';
import { inspectActiveWindow } from '../src/pc/uiAutomation.ts';
import { createPlatformAdapter } from '../src/pc/windows.ts';

/** Real windows on a real desktop, so this only runs on Windows. CI has one. */
describe.runIf(process.platform === 'win32')('typing goes to the window behind Mochi', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-windows-'));
  const open: ChildProcess[] = [];
  afterAll(() => open.forEach((p) => p.kill()));

  /** A window with one text box. Whatever is typed into it is written to a file. */
  const window = async (title: string): Promise<() => string> => {
    const file = join(dir, `${title}.txt`);
    const script = `
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object Windows.Forms.Form
$f.Text = $env:T_TITLE
$t = New-Object Windows.Forms.TextBox
$t.Dock = 'Fill'
$t.Add_TextChanged({ [IO.File]::WriteAllText($env:T_FILE, $t.Text) })
$f.Controls.Add($t)
$b = New-Object Windows.Forms.Button
$b.Text = $env:T_BUTTON
$b.Dock = 'Bottom'
$f.Controls.Add($b)
$f.Add_Shown({ $f.Activate(); $t.Focus(); [IO.File]::WriteAllText($env:T_FILE, '') })
[Windows.Forms.Application]::Run($f)`;
    open.push(
      spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        env: { ...process.env, T_TITLE: title, T_FILE: file, T_BUTTON: 'Șterge fișierul' },
        windowsHide: false,
        stdio: 'ignore',
      }),
    );
    await expect.poll(() => existsSync(file), { timeout: 30_000 }).toBe(true);
    return () => readFileSync(file, 'utf8');
  };

  it('finds it, brings it forward, types there and nowhere else', { timeout: 120_000 }, async () => {
    const pc = createPlatformAdapter();
    const list = await window('Shopping list');
    const mochi = await window('Mochi');

    const target = await pc.typingTarget!();
    expect(target?.title).toBe('Shopping list');
    const seen = await inspectActiveWindow(target!.handle);
    expect(seen.elements.map((e) => e.name)).toContain('Șterge fișierul');
    expect(await pc.focusWindow!(target!.handle)).toBe(true);
    await pc.typeText('milk');
    await expect.poll(list, { timeout: 5000 }).toBe('milk');
    expect(mochi()).toBe('');

    open[0].kill();
    await new Promise((r) => open[0].once('exit', r));
    expect(await pc.focusWindow!(target!.handle)).toBe(false);
  });

  it('copies text with accents and gets the same text back', { timeout: 60_000 }, async () => {
    await writeClipboard('Întâlnire la ora șapte');
    expect((await readClipboard()).text).toBe('Întâlnire la ora șapte');
  });

  it('opens an app, brings it to the front, and says so when there is nothing to bring', { timeout: 90_000 }, async () => {
    const pc = createPlatformAdapter();
    await expect(pc.focusApp('notepad')).rejects.toThrow("doesn't have a window open");
    expect((await pc.openApp('notepad')).message).toBe('Opened Notepad.');
    expect((await pc.focusApp('notepad')).message).toBe('Notepad is in front now.');
    await pc.closeApp('notepad');
  });

  it('sees a program that fills the screen, and not a normal window', { timeout: 60_000 }, async () => {
    const normal = await window('Normal window');
    expect(normal()).toBe('');
    expect(await gameInFront(runPowerShell)).toBeNull();
    const file = join(dir, 'game.txt');
    const script = `
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object Windows.Forms.Form
$f.FormBorderStyle = 'None'
$f.StartPosition = 'Manual'
$f.Bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
$f.Add_Shown({ $f.Activate(); [IO.File]::WriteAllText($env:T_FILE, '') })
[Windows.Forms.Application]::Run($f)`;
    const game = spawn('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...process.env, T_FILE: file }, stdio: 'ignore' });
    open.push(game);
    await expect.poll(() => existsSync(file), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => gameInFront(runPowerShell), { timeout: 10_000 }).toBe('powershell');
    game.kill();
  });
});
