import type { RunPs } from './pc/psWorker.ts';

const CHECK_MS = 15_000;
/** Time for a follow-up question during a game before the memory is taken back. */
const QUIET_MS = 60_000;

/** Programs that fill the screen without being a game. */
const NOT_GAMES =
  /^(?:chrome|msedge|firefox|opera|brave|vivaldi|arc|vlc|mpc-hc(?:64)?|mpc-be(?:64)?|mpv|potplayer(?:mini)?(?:64)?|wmplayer|powerpnt|obs(?:64)?|spotify|discord|teams|ms-teams|zoom|mstsc|code|electron|mochi|explorer|lockapp|applicationframehost|searchhost|startmenuexperiencehost|shellexperiencehost)$/i;

/** Prints the name of the program that covers a whole monitor, or nothing. */
const FULL_SCREEN = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class MochiFullScreen {
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct Info { public int Size; public Rect Monitor; public Rect Work; public uint Flags; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref Info i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
  public static uint Find() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return 0;
    var name = new StringBuilder(64);
    GetClassName(h, name, 64);
    string c = name.ToString();
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd") return 0;
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    int state;
    if (SHQueryUserNotificationState(out state) == 0 && state == 3) return pid; // exclusive full screen
    if (IsZoomed(h) || (GetWindowLong(h, -16) & 0x00C00000) == 0x00C00000) return 0; // a normal window
    Rect r;
    var i = new Info();
    i.Size = Marshal.SizeOf(typeof(Info));
    if (!GetWindowRect(h, out r) || !GetMonitorInfo(MonitorFromWindow(h, 2), ref i)) return 0;
    // With display scaling, Windows rounds these, so allow a couple of pixels.
    return r.L <= i.Monitor.L + 2 && r.T <= i.Monitor.T + 2 && r.R >= i.Monitor.R - 2 && r.B >= i.Monitor.B - 2 ? pid : 0;
  }
}
"@
$id = [MochiFullScreen]::Find()
if ($id -ne 0) { Write-Output (Get-Process -Id $id -ErrorAction SilentlyContinue).ProcessName }
`;

/** The game being played, or null. */
export async function gameInFront(run: RunPs): Promise<string | null> {
  const app = await run(FULL_SCREEN);
  return app && !NOT_GAMES.test(app) ? app : null;
}

export interface GameWatchDeps {
  run: RunPs;
  /** Whether the model holds graphics memory now. Asked first, because it costs next to nothing. */
  loaded: () => Promise<boolean>;
  free: () => void | Promise<void>;
  /** True while the model is answering. */
  busy: () => boolean;
  /** When the model was last used, in ms. */
  lastUsed: () => number;
  now?: () => number;
}

/** Frees the graphics memory if a game is being played. Returns the game it made room for. */
export async function makeRoomForGame({ run, loaded, free, busy, lastUsed, now = Date.now }: GameWatchDeps): Promise<string | null> {
  const inUse = () => busy() || now() - lastUsed() < QUIET_MS;
  if (inUse() || !(await loaded())) return null;
  const game = await gameInFront(run);
  if (!game || inUse()) return null;
  await free();
  return game;
}

export function startGameWatch(deps: GameWatchDeps): void {
  let checking = false;
  setInterval(() => {
    if (checking) return;
    checking = true;
    makeRoomForGame(deps)
      .then((game) => game && console.log(`Freed graphics memory for ${game}.`))
      .catch((e: unknown) => console.warn(`Could not look for a game: ${(e as Error).message}`))
      .finally(() => (checking = false));
  }, CHECK_MS).unref();
}
