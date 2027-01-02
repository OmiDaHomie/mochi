export type MediaAction = 'play_pause' | 'next' | 'previous' | 'volume_up' | 'volume_down' | 'mute';

export interface SystemInfoResult {
  os: string;
  platform: string;
  cpuModel: string;
  cpuCores: number;
  ramTotalGb: number;
  ramFreeGb: number;
  batteryPercent: number | null;
}

export interface WindowTarget {
  /** Window handle, as a decimal string. */
  handle: string;
  app: string;
  title: string;
}

export interface PlatformAdapter {
  readonly os: 'windows' | 'macos';
  openApp(name: string): Promise<{ ok: boolean; resolved: string; message: string }>;
  closeApp(name: string): Promise<{ ok: boolean; resolved: string; message: string }>;
  focusApp(name: string): Promise<{ ok: boolean; resolved: string; message: string }>;
  /** In the default browser, unless one is named. Starts the browser with the page if it isn't open. */
  openUrl(url: string, browser?: string): Promise<{ ok: boolean; url: string; message: string }>;
  webSearch(query: string, browser?: string): Promise<{ ok: boolean; url: string; message: string }>;
  typeText(text: string): Promise<{ ok: boolean; message: string }>;
  pressKeys(keys: string): Promise<{ ok: boolean; message: string }>;
  click(x: number, y: number): Promise<{ ok: boolean; message: string }>;
  moveMouse(x: number, y: number): Promise<{ ok: boolean; message: string }>;
  screenshot(outputDir: string): Promise<{ ok: boolean; path: string; message: string }>;
  mediaControl(action: MediaAction): Promise<{ ok: boolean; action: MediaAction; message: string }>;
  systemInfo(): Promise<SystemInfoResult>;
  discoverInstalledApps(): Promise<string[]>;
  /** The window the person is working in: the front one, or the one right behind Mochi's own windows. */
  typingTarget?(): Promise<WindowTarget | null>;
  /** Brings a window to the front. False when it is gone or Windows refuses. */
  focusWindow?(handle: string): Promise<boolean>;
}

export interface AppSpec {
  friendly: string;
  winLaunch: string;
  winProcess: string;
  macApp: string;
}

export const APP_CATALOG: Record<string, AppSpec> = {
  chrome: { friendly: 'Google Chrome', winLaunch: 'chrome', winProcess: 'chrome', macApp: 'Google Chrome' },
  edge: { friendly: 'Microsoft Edge', winLaunch: 'msedge', winProcess: 'msedge', macApp: 'Microsoft Edge' },
  firefox: { friendly: 'Firefox', winLaunch: 'firefox', winProcess: 'firefox', macApp: 'Firefox' },
  notepad: { friendly: 'Notepad', winLaunch: 'notepad', winProcess: 'notepad', macApp: 'TextEdit' },
  calculator: { friendly: 'Calculator', winLaunch: 'calc', winProcess: 'CalculatorApp', macApp: 'Calculator' },
  spotify: { friendly: 'Spotify', winLaunch: 'spotify', winProcess: 'Spotify', macApp: 'Spotify' },
  vscode: { friendly: 'Visual Studio Code', winLaunch: 'code', winProcess: 'Code', macApp: 'Visual Studio Code' },
  explorer: { friendly: 'File Explorer', winLaunch: 'explorer', winProcess: 'explorer', macApp: 'Finder' },
  discord: { friendly: 'Discord', winLaunch: 'Discord', winProcess: 'Discord', macApp: 'Discord' },
  slack: { friendly: 'Slack', winLaunch: 'slack', winProcess: 'slack', macApp: 'Slack' },
};

/** What Windows starts for each browser. */
const BROWSERS: Record<string, { friendly: string; winLaunch: string }> = {
  firefox: { friendly: 'Firefox', winLaunch: 'firefox' },
  chrome: { friendly: 'Chrome', winLaunch: 'chrome' },
  edge: { friendly: 'Edge', winLaunch: 'msedge' },
  opera: { friendly: 'Opera', winLaunch: 'opera' },
  brave: { friendly: 'Brave', winLaunch: 'brave' },
};

/** The browser someone named. Undefined for "my browser", which means the default one. */
export function resolveBrowser(raw?: string): { friendly: string; winLaunch: string } | undefined {
  const name = Object.keys(BROWSERS).find((b) => new RegExp(`\\b${b}\\b`, 'i').test(raw ?? ''));
  return name ? BROWSERS[name] : undefined;
}

const ALIAS_MAP: Record<string, string> = {
  'google chrome': 'chrome',
  chrome: 'chrome',
  'microsoft edge': 'edge',
  edge: 'edge',
  firefox: 'firefox',
  'mozilla firefox': 'firefox',
  browser: 'firefox',
  'web browser': 'firefox',
  'default browser': 'firefox',
  notepad: 'notepad',
  calc: 'calculator',
  calculator: 'calculator',
  spotify: 'spotify',
  'vs code': 'vscode',
  'visual studio code': 'vscode',
  vscode: 'vscode',
  code: 'vscode',
  'file explorer': 'explorer',
  explorer: 'explorer',
  finder: 'explorer',
  discord: 'discord',
  slack: 'slack',
};

export function normalizeAppKey(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/^the\s+/, '').replace(/\s+app$/, '');
  return ALIAS_MAP[cleaned] ?? cleaned;
}

export function resolveAppSpec(raw: string): AppSpec {
  const key = normalizeAppKey(raw);
  return (
    APP_CATALOG[key] ?? {
      friendly: raw.trim(),
      winLaunch: key,
      winProcess: key,
      macApp: raw.trim(),
    }
  );
}
