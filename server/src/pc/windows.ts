import { mkdirSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { resolveAppSpec, type MediaAction, type PlatformAdapter, type SystemInfoResult, type WindowTarget, resolveBrowser } from './platform.ts';
import { runPowerShell } from './psWorker.ts';
import { getKillSignal, isBlockedKeyCombo, isBlockedTarget } from './safety.ts';

/** Runs a fixed PowerShell script with untrusted values passed ONLY via env vars (never interpolated). */
function runPs(script: string, env: Record<string, string> = {}, timeoutMs?: number): Promise<string> {
  // The kill switch ends the script mid-run.
  return runPowerShell(script, { env, timeoutMs, signal: getKillSignal() });
}

function normalizeSafeUrl(raw: string): string {
  const trimmed = raw.trim();
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withProto);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are allowed.');
  }
  return parsed.toString();
}

const MEDIA_VK: Record<MediaAction, number> = {
  play_pause: 0xb3,
  next: 0xb0,
  previous: 0xb1,
  volume_up: 0xaf,
  volume_down: 0xae,
  mute: 0xad,
};

export class WindowsPlatformAdapter implements PlatformAdapter {
  readonly os = 'windows' as const;

  async openApp(name: string) {
    const spec = resolveAppSpec(name);
    const script = `
$target = $env:MOCHI_APP
$friendly = $env:MOCHI_FRIENDLY
$knownPaths = @{
  'chrome' = @(
    "$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe",
    "\${env:ProgramFiles(x86)}\\Google\\Chrome\\Application\\chrome.exe",
    "$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe"
  )
  'firefox' = @("$env:ProgramFiles\\Mozilla Firefox\\firefox.exe")
  'code' = @("$env:LOCALAPPDATA\\Programs\\Microsoft VS Code\\Code.exe")
  'spotify' = @("$env:APPDATA\\Spotify\\Spotify.exe")
}
$candidates = @($knownPaths[$target])
$found = $null
foreach ($c in $candidates) {
  if ($c -and (Test-Path $c)) { $found = $c; break }
}
if ($found) {
  Start-Process -FilePath $found
} elseif (Get-Command $target -ErrorAction SilentlyContinue) {
  Start-Process -FilePath $target
} else {
  $startApp = Get-StartApps | Where-Object { $_.Name -like "*$friendly*" -or $_.Name -like "*$target*" } | Select-Object -First 1
  if (-not $startApp) { throw "I couldn't find $friendly on this PC." }
  Start-Process "shell:AppsFolder\\$($startApp.AppID)"
  $friendly = $startApp.Name
}
# Starting an app isn't the same as it opening, so look for its window.
for ($i = 0; $i -lt 24; $i++) {
  Start-Sleep -Milliseconds 250
  $window = Get-Process | Where-Object {
    $_.MainWindowHandle -ne 0 -and ($_.ProcessName -eq $env:MOCHI_PROC -or $_.ProcessName -eq $target -or $_.MainWindowTitle -eq $friendly)
  } | Select-Object -First 1
  if ($window) { Write-Output 'seen'; return }
}
Write-Output 'unseen'
`;
    const out = await runPs(script, { MOCHI_APP: spec.winLaunch, MOCHI_FRIENDLY: spec.friendly, MOCHI_PROC: spec.winProcess }, 20_000);
    const message = out.endsWith('unseen')
      ? `I started ${spec.friendly}, but I can't see its window yet.`
      : `Opened ${spec.friendly}.`;
    return { ok: true, resolved: spec.friendly, message };
  }

  async closeApp(name: string) {
    const spec = resolveAppSpec(name);
    // Ask windows to close, as clicking X would, so the app can offer to save. Only windowless processes are stopped.
    const script = `
$proc = $env:MOCHI_PROC
$friendly = $env:MOCHI_FRIENDLY
$procs = @(Get-Process -Name $proc -ErrorAction SilentlyContinue)
if ($procs.Count -eq 0) {
  $procs = @(Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle -like "*$friendly*" })
}
if ($procs.Count -eq 0) { throw "Could not find running app '$friendly'." }
$windowed = @($procs | Where-Object { $_.MainWindowHandle -ne 0 })
if ($windowed.Count -eq 0) {
  $procs | Stop-Process -ErrorAction Stop
  Write-Output 'closed'
  return
}
$windowed | ForEach-Object { $_.CloseMainWindow() | Out-Null }
for ($i = 0; $i -lt 12; $i++) {
  Start-Sleep -Milliseconds 250
  $open = @($windowed | Where-Object { $_.Refresh(); -not $_.HasExited -and $_.MainWindowHandle -ne 0 })
  if ($open.Count -eq 0) { Write-Output 'closed'; return }
}
Write-Output 'waiting'
`;
    const out = await runPs(script, { MOCHI_PROC: spec.winProcess, MOCHI_FRIENDLY: spec.friendly });
    const message = out.endsWith('waiting')
      ? `Asked ${spec.friendly} to close, but it's still open. It may be asking you to save.`
      : `Closed ${spec.friendly}.`;
    return { ok: true, resolved: spec.friendly, message };
  }

  async focusApp(name: string) {
    const spec = resolveAppSpec(name);
    // Store apps share one host process, so those are found by their exact title.
    const script = `
$p = Get-Process | Where-Object {
  $_.MainWindowHandle -ne 0 -and ($_.ProcessName -eq $env:MOCHI_PROC -or $_.MainWindowTitle -eq $env:MOCHI_FRIENDLY)
} | Select-Object -First 1
if ($p) { Write-Output $p.MainWindowHandle }
`;
    const handle = await runPs(script, { MOCHI_PROC: spec.winProcess, MOCHI_FRIENDLY: spec.friendly });
    if (!handle) throw new Error(`${spec.friendly} doesn't have a window open.`);
    // Tries for a moment, then checks which window is really in front.
    if (!(await this.focusWindow(handle))) throw new Error(`Windows didn't let me bring ${spec.friendly} to the front.`);
    return { ok: true, resolved: spec.friendly, message: `${spec.friendly} is in front now.` };
  }

  async openUrl(rawUrl: string, browser?: string) {
    const url = normalizeSafeUrl(rawUrl);
    return { ok: true, url, message: `Opened ${url}${await this.showInBrowser(url, browser)}.` };
  }

  async webSearch(query: string, browser?: string) {
    const url = `https://www.google.com/search?q=${encodeURIComponent(query.trim())}`;
    return { ok: true, url, message: `Searched for "${query.trim()}"${await this.showInBrowser(url, browser)}.` };
  }

  /** One step, whether or not the browser is already open. Returns where it went, for the message. */
  private async showInBrowser(url: string, browser?: string): Promise<string> {
    const named = resolveBrowser(browser);
    const script = `
if ($env:MOCHI_BROWSER) {
  try {
    Start-Process -FilePath $env:MOCHI_BROWSER -ArgumentList $env:MOCHI_URL
    Write-Output 'named'
    return
  } catch {}
}
Start-Process -FilePath $env:MOCHI_URL`;
    // As an argument the address must stay in one piece.
    const safe = url.replace(/["'\s]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
    const out = await runPs(script, { MOCHI_URL: safe, MOCHI_BROWSER: named?.winLaunch ?? '' });
    if (!named) return '';
    return out.endsWith('named') ? ` in ${named.friendly}` : ` in your default browser, because ${named.friendly} didn't start`;
  }

  async typingTarget(): Promise<WindowTarget | null> {
    const script = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class MochiFront {
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
  // Top window first. Skips Mochi (the app, its overlay and Live bar, or a browser tab showing it), tool windows,
  // hidden store apps, and windows that clicks go through or that can't be typed in.
  public static string Find(uint mochi) {
    string found = "";
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || IsIconic(h)) return true;
      if ((GetWindowLong(h, -20) & (0x80 | 0x20 | 0x08000000)) != 0) return true;
      int cloaked = 0;
      DwmGetWindowAttribute(h, 14, out cloaked, 4);
      if (cloaked != 0) return true;
      var s = new StringBuilder(512);
      GetWindowText(h, s, 512);
      string title = s.ToString();
      if (title == "" || title == "Program Manager" || title == "Mochi" || title == "Mochi Overlay" || title == "Mochi Live" || title.StartsWith("Mochi - ")) return true;
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (mochi != 0 && pid == mochi) return true;
      found = h.ToInt64() + "|" + pid + "|" + title;
      return false;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$parts = [MochiFront]::Find([uint32]$env:MOCHI_PID).Split('|', 3)
if ($parts.Count -eq 3) {
  $p = Get-Process -Id ([int]$parts[1]) -ErrorAction SilentlyContinue
  Write-Output "$($parts[0])|$($p.ProcessName)|$($parts[2])"
}
`;
    const out = await runPs(script, { MOCHI_PID: String(Number(process.env.MOCHI_DESKTOP_PID) || 0) });
    const [handle, app, ...title] = out.split('|');
    return handle ? { handle, app: app ?? '', title: title.join('|') } : null;
  }

  async focusWindow(handle: string): Promise<boolean> {
    // Windows only lets the program in front hand over the front, so borrow its input queue for a moment.
    const script = `
Add-Type @"
using System;
using System.Threading;
using System.Runtime.InteropServices;
public class MochiFocus {
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  public static bool Go(long handle) {
    var h = new IntPtr(handle);
    if (!IsWindow(h)) return false;
    if (IsIconic(h)) ShowWindow(h, 9);
    for (int i = 0; i < 10; i++) {
      var front = GetForegroundWindow();
      if (front == h) return true;
      uint me = GetCurrentThreadId(), other = GetWindowThreadProcessId(front, IntPtr.Zero);
      bool joined = other != 0 && other != me && AttachThreadInput(me, other, true);
      BringWindowToTop(h);
      SetForegroundWindow(h);
      if (joined) AttachThreadInput(me, other, false);
      Thread.Sleep(60);
    }
    return GetForegroundWindow() == h;
  }
}
"@
Write-Output ([MochiFocus]::Go([long]$env:MOCHI_HWND))
`;
    return (await runPs(script, { MOCHI_HWND: handle })) === 'True';
  }

  async typeText(text: string) {
    const script = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:MOCHI_TEXT)
`;
    // Escape SendKeys special chars so literal text is typed safely
    const escaped = text.replace(/([+^%~(){}[\]])/g, '{$1}');
    await runPs(script, { MOCHI_TEXT: escaped });
    return { ok: true, message: `Typed ${text.length} characters.` };
  }

  async pressKeys(keys: string) {
    if (isBlockedKeyCombo(keys)) {
      throw new Error(`Blocked for safety: key combo "${keys}" is not allowed.`);
    }
    const script = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:MOCHI_KEYS)
`;
    await runPs(script, { MOCHI_KEYS: keys });
    return { ok: true, message: `Pressed keys: ${keys}.` };
  }

  async moveMouse(x: number, y: number) {
    const script = `
Add-Type @"
using System.Runtime.InteropServices;
public class MochiMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
}
"@
[MochiMouse]::SetCursorPos([int]$env:MOCHI_X, [int]$env:MOCHI_Y) | Out-Null
`;
    await runPs(script, { MOCHI_X: String(Math.round(x)), MOCHI_Y: String(Math.round(y)) });
    return { ok: true, message: `Moved mouse to (${Math.round(x)}, ${Math.round(y)}).` };
  }

  async click(x: number, y: number) {
    const script = `
Add-Type @"
using System.Runtime.InteropServices;
public class MochiClick {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);
}
"@
[MochiClick]::SetCursorPos([int]$env:MOCHI_X, [int]$env:MOCHI_Y) | Out-Null
[MochiClick]::mouse_event(0x0002, 0, 0, 0, 0)
[MochiClick]::mouse_event(0x0004, 0, 0, 0, 0)
`;
    await runPs(script, { MOCHI_X: String(Math.round(x)), MOCHI_Y: String(Math.round(y)) });
    return { ok: true, message: `Clicked at (${Math.round(x)}, ${Math.round(y)}).` };
  }

  async screenshot(outputDir: string) {
    const fgScript = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MochiFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
"@
$h = [MochiFg]::GetForegroundWindow()
if ($h -ne [IntPtr]::Zero) {
  [uint32]$wpid = 0
  [MochiFg]::GetWindowThreadProcessId($h, [ref]$wpid) | Out-Null
  $p = Get-Process -Id $wpid -ErrorAction SilentlyContinue
  if ($p) { Write-Output "$($p.ProcessName)|$($p.MainWindowTitle)" }
}
`;
    const fgRaw = await runPs(fgScript).catch(() => '');
    const [procName = '', winTitle = ''] = fgRaw.split('|');
    if ((procName && isBlockedTarget(procName)) || (winTitle && isBlockedTarget(winTitle))) {
      throw new Error(`Refused screenshot: active window "${procName || winTitle}" is on the protected blocklist.`);
    }

    mkdirSync(outputDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outPath = join(outputDir, `screenshot-${stamp}.png`);
    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bmp.Save($env:MOCHI_SHOT, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
`;
    await runPs(script, { MOCHI_SHOT: outPath });
    return { ok: true, path: outPath, message: `Saved screenshot to ${outPath}.` };
  }

  async mediaControl(action: MediaAction) {
    const vk = MEDIA_VK[action];
    const repeats = action === 'volume_up' || action === 'volume_down' ? 4 : 1;
    const script = `
Add-Type @"
using System.Runtime.InteropServices;
public class MochiMedia {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, int dwExtraInfo);
}
"@
$vk = [byte][int]$env:MOCHI_VK
for ($i = 0; $i -lt [int]$env:MOCHI_REP; $i++) {
  [MochiMedia]::keybd_event($vk, 0, 0, 0)
  [MochiMedia]::keybd_event($vk, 0, 2, 0)
}
`;
    await runPs(script, { MOCHI_VK: String(vk), MOCHI_REP: String(repeats) });
    return { ok: true, action, message: `Media action: ${action.replace('_', ' ')}.` };
  }

  async systemInfo(): Promise<SystemInfoResult> {
    const cpus = os.cpus();
    let batteryPercent: number | null = null;
    try {
      const out = await runPs(
        '(Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty EstimatedChargeRemaining)',
      );
      if (out && /^\d+$/.test(out)) batteryPercent = Number(out);
    } catch {
      batteryPercent = null;
    }
    return {
      os: `${os.type()} ${os.release()}`,
      platform: 'windows',
      cpuModel: cpus[0]?.model ?? 'Unknown CPU',
      cpuCores: cpus.length,
      ramTotalGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
      ramFreeGb: Number((os.freemem() / 1024 ** 3).toFixed(1)),
      batteryPercent,
    };
  }

  async discoverInstalledApps(): Promise<string[]> {
    try {
      const out = await runPs(
        'Get-StartApps | Select-Object -ExpandProperty Name | Sort-Object -Unique | Select-Object -First 80',
      );
      return out ? out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
    } catch {
      return [];
    }
  }
}

/** The given adapter, or the real one. Undefined where Mochi can't control the PC. */
export function currentAdapter(given?: PlatformAdapter): PlatformAdapter | undefined {
  return given ?? (process.platform === 'win32' ? new WindowsPlatformAdapter() : undefined);
}

export function createPlatformAdapter(): PlatformAdapter {
  if (process.platform === 'win32') return new WindowsPlatformAdapter();
  // shortcut: macOS adapter stubbed so adding darwin later does not touch core router/safety
  throw new Error(`Platform "${process.platform}" adapter is not implemented yet.`);
}
