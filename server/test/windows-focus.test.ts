import { afterAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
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

  /** What is on screen, for the message of a failed test. */
  const screen = () =>
    runPowerShell(`
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class MochiTestFront {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int max);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static string Tell() {
    var h = GetForegroundWindow(); var s = new StringBuilder(64); Rect r; uint pid;
    GetClassName(h, s, 64); GetWindowRect(h, out r); GetWindowThreadProcessId(h, out pid);
    return "front pid " + pid + ", class " + s + ", style " + GetWindowLong(h, -16).ToString("X") + ", rect " + r.L + "," + r.T + "," + r.R + "," + r.B;
  }
}
"@
Add-Type -AssemblyName System.Windows.Forms
[MochiTestFront]::Tell()
'monitors ' + (([Windows.Forms.Screen]::AllScreens | ForEach-Object { $_.Bounds.ToString() }) -join ' ')
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -match 'notepad|powershell' } | ForEach-Object { "$($_.Id) $($_.ProcessName) $($_.MainWindowHandle)" }
`).catch((e: Error) => e.message);
  /** Runs a check, and adds what was on screen if it fails. */
  const explained = async (check: () => Promise<void>) => {
    try {
      await check();
    } catch (e) {
      throw new Error(`${(e as Error).message}\nON SCREEN: ${await screen()}`, { cause: e });
    }
  };

  /** Exactly what the inspection script prints and complains about, and everything Windows says is in the window. */
  const rawInspect = (handle: string) => {
    const worker = join(import.meta.dirname, '../src/pc/uia-worker.ps1');
    const ps = (args: string[], input?: string) => {
      const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], { input, encoding: 'utf8', timeout: 30_000 });
      return `${r.stdout}\nERR ${r.stderr}`;
    };
    const all = `
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
function Tell($label) {
  $r = [Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]${handle})
  $label
  $r.FindAll('Subtree', [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $c = $_.Current; "$($c.ControlType.ProgrammaticName) class=$($c.ClassName) name=$($c.Name) off=$($c.IsOffscreen) $($c.BoundingRectangle)" }
}
Tell 'BEFORE'
$h = [Reflection.Assembly]::Load('UIAutomationClientsideProviders, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
[Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($h.GetName())
Tell 'AFTER'`;
    return `${ps(['-File', worker], `inspect ${handle}\nquit\n`)}\nWINDOWS: ${ps(['-Command', all])}`;
  };

  it('finds it, brings it forward, types there and nowhere else', { timeout: 120_000 }, async () => {
    const pc = createPlatformAdapter();
    const list = await window('Shopping list');
    const mochi = await window('Mochi');
    // These are in front too when Mochi runs, and it doesn't always know that they are its own.
    await window('Mochi Overlay');
    await window('Mochi Live');

    const target = await pc.typingTarget!();
    expect(target?.title).toBe('Shopping list');
    const seen = await inspectActiveWindow(target!.handle);
    if (!seen.elements.some((e) => e.name === 'Șterge fișierul')) {
      throw new Error(`Button not seen.\nMOCHI: ${JSON.stringify(seen)}\nWORKER: ${rawInspect(target!.handle)}`);
    }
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
    await explained(async () => {
      await expect(pc.focusApp('notepad')).rejects.toThrow("doesn't have a window open");
      expect((await pc.openApp('notepad')).message).toBe('Opened Notepad.');
      expect((await pc.focusApp('notepad')).message).toBe('Notepad is in front now.');
    });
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
$f.Add_Shown({ [IO.File]::WriteAllText($env:T_FILE, $f.Handle.ToString()) })
[Windows.Forms.Application]::Run($f)`;
    const game = spawn('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...process.env, T_FILE: file }, stdio: 'ignore' });
    open.push(game);
    await expect.poll(() => existsSync(file) && readFileSync(file, 'utf8'), { timeout: 30_000 }).toMatch(/^\d+$/);
    // Windows doesn't let a program started in the background take the front, as a game started by a person does.
    await explained(async () => {
      expect(await createPlatformAdapter().focusWindow!(readFileSync(file, 'utf8'))).toBe(true);
      await expect.poll(() => gameInFront(runPowerShell), { timeout: 10_000 }).toBe('powershell');
    });
    game.kill();
  });
});
