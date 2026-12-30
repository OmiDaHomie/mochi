const { app, BrowserWindow, Menu, Notification, Tray, dialog, globalShortcut, ipcMain, nativeImage, powerMonitor, screen, shell } = require('electron');
const { spawn } = require('node:child_process');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createRestartPolicy, lastProblem, openServerLog } = require('./serverGuard.cjs');

const PREFS_FILE = path.join(__dirname, 'window-prefs.json');
const DEFAULT_WINDOW_PREFS = {
  mainDisplayIndex: 0,
  liveDisplayIndex: -1, // -1 = same as mainDisplayIndex
  alwaysOnTop: false,
  startMinimized: false,
  rememberBounds: true,
  bounds: null,
};

function loadWindowPrefs() {
  try {
    if (existsSync(PREFS_FILE)) {
      const parsed = JSON.parse(readFileSync(PREFS_FILE, 'utf8'));
      return { ...DEFAULT_WINDOW_PREFS, ...parsed };
    }
  } catch {}
  return { ...DEFAULT_WINDOW_PREFS };
}

function saveWindowPrefs(prefs) {
  try {
    writeFileSync(PREFS_FILE, JSON.stringify(prefs, null, 2), 'utf8');
  } catch {}
}

let windowPrefs = loadWindowPrefs();

function getResolvedDisplay(preferredIndex) {
  const displays = screen.getAllDisplays();
  if (displays.length === 0) return { display: screen.getPrimaryDisplay(), index: 0 };
  const idx = preferredIndex >= 0 && preferredIndex < displays.length ? preferredIndex : 0;
  return { display: displays[idx], index: idx };
}

function getEffectiveLiveDisplayIndex() {
  return windowPrefs.liveDisplayIndex >= 0 ? windowPrefs.liveDisplayIndex : windowPrefs.mainDisplayIndex;
}

const ROOT_DIR = path.resolve(__dirname, '..');
const SERVER_DIR = path.join(ROOT_DIR, 'server');
const TOKEN_FILE = path.join(SERVER_DIR, '.device-token');
const SERVER_LOG = path.join(SERVER_DIR, 'logs', 'server.log');
const ICON_ICO = path.join(__dirname, 'mochi.ico');
const ENV_FILE = path.join(SERVER_DIR, '.env');
if (existsSync(ENV_FILE)) {
  try {
    process.loadEnvFile(ENV_FILE);
  } catch {}
}
const PORT = Number(process.env.PORT || 8787);
const BASE_URL = `http://127.0.0.1:${PORT}`;

let mainWindow = null;
const overlayWindows = new Map();
let liveBarWin = null;
let targetDisplayIndex = getEffectiveLiveDisplayIndex();
let overlayReq = null;
let overlayReconnectTimer = null;
let tray = null;
let serverProc = null;
const restarts = createRestartPolicy();
let serverRestartTimer = null;
let isQuitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

function isServerHealthy() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/health`, { timeout: 1000 }, (res) => {
      res.resume();
      // /health returns 200 (with token) or 401 (auth-protected) once the server is listening
      resolve(res.statusCode === 200 || res.statusCode === 401);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureOllamaRunning() {
  const up = await new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:11434/api/tags', { timeout: 1000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
  if (up) return;
  try {
    const ollamaApp = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama app.exe');
    // Prefer Ollama's GUI tray launcher (zero console flashes); avoid detached:true on console exes.
    const ollamaProc = existsSync(ollamaApp)
      ? spawn(ollamaApp, [], { windowsHide: true, stdio: 'ignore' })
      : spawn('ollama', ['serve'], { windowsHide: true, stdio: 'ignore' });
    ollamaProc.unref();
    ollamaProc.on('error', () => {});
  } catch {}
}

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const DEFAULT_MODEL = 'qwen3:14b';

async function ensureServerRunning() {
  const backendUrl = process.env.OLLAMA_URL || DEFAULT_OLLAMA_URL;
  // Mochi runs Loyal 6GB itself, so Ollama isn't needed for it
  if (process.env.MODEL !== 'loyal-6gb' && !/\/v1\/?$/i.test(backendUrl.trim())) {
    await ensureOllamaRunning();
  }
  if (await isServerHealthy()) return;

  const tsxCli = path.join(SERVER_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (!existsSync(tsxCli)) {
    dialog.showErrorBox(
      'Mochi Setup Needed',
      'Run "npm run setup" in the Mochi folder first to install dependencies and build the UI.',
    );
    app.quit();
    process.exit(1);
  }
  const log = openServerLog(SERVER_LOG);
  const child = spawn('node', [tsxCli, 'src/main.ts'], {
    cwd: SERVER_DIR,
    windowsHide: true,
    stdio: ['ignore', log.fd, log.fd],
    env: {
      ...process.env,
      OLLAMA_URL: backendUrl,
      MODEL: process.env.MODEL || DEFAULT_MODEL,
      BIND: '127.0.0.1',
      PORT: String(PORT),
      // This window talks plain HTTP to localhost. Empty values also stop server/.env from turning HTTPS on.
      TLS_CERT: '',
      TLS_KEY: '',
      MOCHI_DESKTOP_PID: String(process.pid),
    },
  });
  log.close(); // the server has its own copy
  serverProc = child;
  child.on('error', (e) => {
    // Node.js itself didn't start, so there is no exit to wait for and nothing in the log.
    if (serverProc === child) serverProc = null;
    void showServerProblem(e.code === 'ENOENT' ? 'Node.js was not found. Install it from nodejs.org.' : e.message);
  });
  child.on('exit', (code) => {
    if (serverProc === child) serverProc = null;
    if (isQuitting || code === 0) return;
    const delayMs = restarts.next();
    if (delayMs === null) return void showServerProblem(lastProblem(SERVER_LOG));
    serverRestartTimer = setTimeout(() => {
      serverRestartTimer = null;
      if (!isQuitting) void ensureServerRunning();
    }, delayMs);
  });

  for (let i = 0; i < 60; i++) {
    if (await isServerHealthy()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

let showingServerProblem = false;
let markWindowReady;
const windowReady = new Promise((r) => (markWindowReady = r));

/** Mochi can't work without its server, so say so instead of sitting there silently. */
async function showServerProblem(reason) {
  if (showingServerProblem || isQuitting) return;
  showingServerProblem = true;
  // Attached to Mochi's window, or it would end up hidden behind it.
  await windowReady;
  const parent = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? [mainWindow] : [];
  const { response } = await dialog.showMessageBox(...parent, {
    type: 'error',
    title: 'Mochi',
    message: 'Mochi stopped working',
    detail: `${reason || 'It closed several times in a row.'}\n\nThe log has the details: server\\logs\\server.log`,
    buttons: ['Try again', 'Open the log', 'Quit Mochi'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  showingServerProblem = false;
  if (response === 2) {
    isQuitting = true;
    return app.quit();
  }
  if (response === 1) {
    await shell.openPath(SERVER_LOG);
    return showServerProblem(reason);
  }
  restarts.reset();
  await ensureServerRunning();
  if (mainWindow && (await isServerHealthy())) void mainWindow.loadURL(getAppUrl());
}

function getDeviceToken() {
  if (existsSync(TOKEN_FILE)) {
    return readFileSync(TOKEN_FILE, 'utf8').trim();
  }
  return '';
}

function getAppUrl() {
  const token = getDeviceToken();
  if (token) return `${BASE_URL}/#token=${encodeURIComponent(token)}`;
  return `${BASE_URL}/`;
}

function loadAppIcon() {
  if (existsSync(ICON_ICO)) return nativeImage.createFromPath(ICON_ICO);
  return nativeImage.createEmpty();
}

async function clearDesktopCaches(win) {
  try {
    const ses = win.webContents.session;
    await ses.clearCache();
    await ses.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] });
  } catch {
    // Non-fatal; continue loading fresh app URL
  }
}

async function createWindow() {
  const { display } = getResolvedDisplay(windowPrefs.mainDisplayIndex);
  const wa = display.workArea;
  const savedBounds = windowPrefs.rememberBounds && windowPrefs.bounds ? windowPrefs.bounds : null;
  const width = savedBounds?.width && savedBounds.width >= 380 ? savedBounds.width : Math.min(1240, wa.width - 40);
  const height = savedBounds?.height && savedBounds.height >= 620 ? savedBounds.height : Math.min(860, wa.height - 40);
  const x =
    savedBounds &&
    typeof savedBounds.x === 'number' &&
    savedBounds.x >= wa.x - 100 &&
    savedBounds.x < wa.x + wa.width - 100
      ? savedBounds.x
      : Math.round(wa.x + (wa.width - width) / 2);
  const y =
    savedBounds &&
    typeof savedBounds.y === 'number' &&
    savedBounds.y >= wa.y - 40 &&
    savedBounds.y < wa.y + wa.height - 100
      ? savedBounds.y
      : Math.round(wa.y + (wa.height - height) / 2);

  mainWindow = new BrowserWindow({
    title: 'Mochi',
    x,
    y,
    width,
    height,
    minWidth: 380,
    minHeight: 620,
    backgroundColor: '#161311',
    icon: loadAppIcon(),
    autoHideMenuBar: true,
    alwaysOnTop: Boolean(windowPrefs.alwaysOnTop),
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (!windowPrefs.startMinimized) mainWindow.show();
    markWindowReady();
  });

  const persistBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed() || !windowPrefs.rememberBounds) return;
    windowPrefs.bounds = mainWindow.getBounds();
    saveWindowPrefs(windowPrefs);
  };
  mainWindow.on('moved', persistBounds);
  mainWindow.on('resized', persistBounds);

  // Open external http/https links in the user's default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(BASE_URL)) {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  await clearDesktopCaches(mainWindow);
  mainWindow.loadURL(getAppUrl());
}

function getOrCreateOverlayForDisplay(display) {
  const existing = overlayWindows.get(display.id);
  if (existing && !existing.isDestroyed()) {
    existing.setBounds(display.bounds);
    return existing;
  }
  const { bounds } = display;
  const ov = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    resizable: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  ov.setAlwaysOnTop(true, 'screen-saver');
  ov.setIgnoreMouseEvents(true, { forward: true });
  ov.setContentProtection(true);
  ov.loadFile(path.join(__dirname, 'overlay.html'));
  ov.on('closed', () => {
    overlayWindows.delete(display.id);
  });
  overlayWindows.set(display.id, ov);
  return ov;
}

function ensureAllOverlayWindows() {
  const displays = screen.getAllDisplays();
  const activeIds = new Set(displays.map((d) => d.id));
  for (const [id, win] of overlayWindows.entries()) {
    if (!activeIds.has(id)) {
      if (!win.isDestroyed()) win.destroy();
      overlayWindows.delete(id);
    }
  }
  return displays.map((d) => getOrCreateOverlayForDisplay(d));
}

function createLiveBarWindow() {
  if (liveBarWin && !liveBarWin.isDestroyed()) return liveBarWin;
  const displays = screen.getAllDisplays();
  const idx = targetDisplayIndex < displays.length ? targetDisplayIndex : 0;
  const { bounds } = displays[idx];
  const width = 680;
  const height = 116;
  const x = Math.round(bounds.x + (bounds.width - width) / 2);
  const y = bounds.y + 18;
  liveBarWin = new BrowserWindow({
    x,
    y,
    width,
    height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      partition: 'mochi-live',
    },
  });
  liveBarWin.setAlwaysOnTop(true, 'floating');
  liveBarWin.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: [`${BASE_URL}/*`] },
    (details, callback) => {
      const token = getDeviceToken();
      details.requestHeaders['Origin'] = BASE_URL;
      if (token) details.requestHeaders['Authorization'] = `Bearer ${token}`;
      callback({ requestHeaders: details.requestHeaders });
    },
  );
  liveBarWin.loadFile(path.join(__dirname, 'livebar.html'), {
    query: { port: String(PORT) },
  });
  liveBarWin.webContents.on('did-finish-load', () => {
    if (!liveBarWin || liveBarWin.isDestroyed()) return;
    const allDisplays = screen.getAllDisplays();
    const curIdx = targetDisplayIndex < allDisplays.length ? targetDisplayIndex : 0;
    const { bounds: curBounds } = allDisplays[curIdx];
    const cfg = { displayIndex: curIdx, displayCount: allDisplays.length, displayBounds: curBounds };
    postServerAction('/pc/live/config', { displayIndex: curIdx, displayBounds: curBounds });
    void liveBarWin.webContents
      .executeJavaScript(`window.__mochiLiveConfig && window.__mochiLiveConfig(${JSON.stringify(cfg)})`)
      .catch(() => {});
  });
  liveBarWin.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      liveBarWin.hide();
    }
  });
  liveBarWin.on('closed', () => {
    liveBarWin = null;
  });
  return liveBarWin;
}

function sendToOverlay(ov, ev) {
  const send = () => {
    if (!ov.isDestroyed()) {
      void ov.webContents
        .executeJavaScript(`window.__mochiOverlay && window.__mochiOverlay(${JSON.stringify(ev)})`)
        .catch(() => {});
    }
  };
  if (ov.webContents.isLoading()) {
    ov.webContents.once('did-finish-load', send);
  } else {
    send();
  }
}

async function openMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) await createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** A Windows notification. It goes through the tray icon, which works without installing Mochi as an app. */
function notify(title, message) {
  if (process.platform === 'win32' && tray) {
    tray.displayBalloon({ title, content: message || title, icon: loadAppIcon(), largeIcon: false });
    return;
  }
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body: message, icon: loadAppIcon() });
  n.on('click', () => void openMainWindow());
  n.show();
}

function forwardOverlayEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.kind === 'kill') return;
  if (ev.kind === 'notify') {
    notify(String(ev.title || 'Mochi'), String(ev.message || ''));
    return;
  }
  if (ev.kind === 'config') {
    // Only move the Live Bar when the config event explicitly carries a new displayIndex AND
    // the display actually differs AND the bar is not just syncing from an unrelated mode change.
    if (typeof ev.displayIndex === 'number' && ev.displayBounds) {
      const displays = screen.getAllDisplays();
      if (displays.length > 0) {
        const clamped = ((ev.displayIndex % displays.length) + displays.length) % displays.length;
        if (clamped !== targetDisplayIndex) {
          targetDisplayIndex = clamped;
          windowPrefs.liveDisplayIndex = clamped;
          saveWindowPrefs(windowPrefs);
          if (liveBarWin && !liveBarWin.isDestroyed()) {
            const { bounds } = displays[clamped];
            const width = 680;
            liveBarWin.setBounds({
              x: Math.round(bounds.x + (bounds.width - width) / 2),
              y: bounds.y + 18,
              width,
              height: 116,
            });
          }
        }
      }
    }
    if (liveBarWin && !liveBarWin.isDestroyed()) {
      const displayCount = screen.getAllDisplays().length;
      const payload = { ...ev, displayIndex: targetDisplayIndex, displayCount };
      void liveBarWin.webContents
        .executeJavaScript(`window.__mochiLiveConfig && window.__mochiLiveConfig(${JSON.stringify(payload)})`)
        .catch(() => {});
    }
    return;
  }

  if (ev.kind === 'live_mode') {
    if (ev.active) {
      for (const ov of ensureAllOverlayWindows()) {
        ov.showInactive();
        sendToOverlay(ov, { kind: 'live_mode', active: true });
      }
      const bar = createLiveBarWindow();
      if (targetDisplayIndex > 0) bar.showInactive();
      else {
        bar.show();
        bar.focus();
      }
    } else {
      if (liveBarWin && !liveBarWin.isDestroyed()) liveBarWin.hide();
      for (const ov of overlayWindows.values()) {
        if (!ov.isDestroyed()) {
          sendToOverlay(ov, { kind: 'live_mode', active: false });
          sendToOverlay(ov, { kind: 'clear' });
          ov.hide();
        }
      }
    }
    return;
  }

  if (ev.kind === 'clear') {
    for (const ov of overlayWindows.values()) {
      if (!ov.isDestroyed()) sendToOverlay(ov, { kind: 'clear' });
    }
    return;
  }

  if (ev.kind === 'suspended') {
    for (const ov of overlayWindows.values()) {
      if (!ov.isDestroyed()) sendToOverlay(ov, ev);
    }
    if (ev.suspended && liveBarWin && !liveBarWin.isDestroyed()) {
      liveBarWin.hide();
    }
    return;
  }

  if (ev.kind === 'subtitle' || ev.kind === 'checklist' || ev.kind === 'choices') {
    for (const ov of overlayWindows.values()) {
      if (!ov.isDestroyed()) sendToOverlay(ov, ev);
    }
    if (liveBarWin && !liveBarWin.isDestroyed()) {
      void liveBarWin.webContents
        .executeJavaScript(`window.__mochiLiveOverlay && window.__mochiLiveOverlay(${JSON.stringify(ev)})`)
        .catch(() => {});
    }
    return;
  }

  const hasCoords = typeof ev.x === 'number' && typeof ev.y === 'number';
  const display = hasCoords
    ? screen.getDisplayNearestPoint({ x: Math.round(ev.x), y: Math.round(ev.y) })
    : screen.getPrimaryDisplay();
  const { bounds, scaleFactor } = display;
  const sf = scaleFactor || 1;
  const scaled = { ...ev };
  if (typeof scaled.x === 'number') scaled.x = scaled.x / sf - bounds.x;
  if (typeof scaled.y === 'number') scaled.y = scaled.y / sf - bounds.y;
  if (typeof scaled.toX === 'number') scaled.toX = scaled.toX / sf - bounds.x;
  if (typeof scaled.toY === 'number') scaled.toY = scaled.toY / sf - bounds.y;
  if (typeof scaled.width === 'number') scaled.width = scaled.width / sf;
  if (typeof scaled.height === 'number') scaled.height = scaled.height / sf;

  // Auto-reposition liveBar if a target ring overlaps its top-center region
  if (scaled.kind === 'ring' && liveBarWin && !liveBarWin.isDestroyed() && liveBarWin.isVisible()) {
    const lb = liveBarWin.getBounds();
    const targetTop = (scaled.y || 0) - (scaled.height || 0) / 2 + bounds.y;
    if (targetTop < lb.y + lb.height + 12) {
      liveBarWin.setBounds({
        x: lb.x,
        y: bounds.y + bounds.height - lb.height - 24,
        width: lb.width,
        height: lb.height,
      });
    }
  }

  const ov = getOrCreateOverlayForDisplay(display);
  if (!ov.isVisible()) {
    ov.showInactive();
  }
  sendToOverlay(ov, scaled);
}

function connectOverlayStream() {
  if (isQuitting) return;
  if (overlayReq) {
    overlayReq.destroy();
    overlayReq = null;
  }
  const token = getDeviceToken();
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const req = http.get(`${BASE_URL}/pc/overlay/stream`, { headers }, (res) => {
    if (res.statusCode !== 200) {
      res.resume();
      scheduleOverlayReconnect();
      return;
    }
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      const parts = buf.split('\n\n');
      buf = parts.pop() || '';
      for (const block of parts) {
        for (const line of block.split('\n')) {
          if (line.startsWith('data: ')) {
            try {
              forwardOverlayEvent(JSON.parse(line.slice(6)));
            } catch {}
          }
        }
      }
    });
    res.on('end', scheduleOverlayReconnect);
    res.on('error', scheduleOverlayReconnect);
  });
  req.on('error', scheduleOverlayReconnect);
  overlayReq = req;
}

function scheduleOverlayReconnect() {
  if (isQuitting || overlayReconnectTimer) return;
  overlayReconnectTimer = setTimeout(() => {
    overlayReconnectTimer = null;
    connectOverlayStream();
  }, 2000);
}

function postServerAction(pathname, body = {}, onStatus) {
  const token = getDeviceToken();
  const payload = JSON.stringify(body);
  const req = http.request(
    `${BASE_URL}${pathname}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    },
    (res) => {
      res.resume();
      onStatus?.(res.statusCode);
    },
  );
  req.on('error', () => {});
  req.end(payload);
}

function moveLiveBarToDisplay(index, persist = true) {
  const displays = screen.getAllDisplays();
  if (displays.length === 0) return;
  const idx = ((index % displays.length) + displays.length) % displays.length;
  targetDisplayIndex = idx;
  if (persist) {
    windowPrefs.liveDisplayIndex = idx;
    saveWindowPrefs(windowPrefs);
  }
  const { bounds } = displays[idx];
  const bar = createLiveBarWindow();
  const width = 680;
  bar.setBounds({
    x: Math.round(bounds.x + (bounds.width - width) / 2),
    y: bounds.y + 18,
    width,
    height: 116,
  });
  const cfg = { displayIndex: idx, displayCount: displays.length, displayBounds: bounds };
  postServerAction('/pc/live/config', { displayIndex: idx, displayBounds: bounds });
  if (!bar.isDestroyed()) {
    void bar.webContents
      .executeJavaScript(`window.__mochiLiveConfig && window.__mochiLiveConfig(${JSON.stringify(cfg)})`)
      .catch(() => {});
  }
}

function syncDisplayLayout() {
  const displays = screen.getAllDisplays();
  if (displays.length === 0) return;
  if (targetDisplayIndex >= displays.length) {
    targetDisplayIndex = 0;
  }
  const activeIds = new Set(displays.map((d) => d.id));
  for (const [id, win] of overlayWindows.entries()) {
    if (!activeIds.has(id)) {
      if (!win.isDestroyed()) win.destroy();
      overlayWindows.delete(id);
    }
  }
  for (const d of displays) {
    const existing = overlayWindows.get(d.id);
    if (existing && !existing.isDestroyed()) {
      existing.setBounds(d.bounds);
    }
  }
  if (liveBarWin && !liveBarWin.isDestroyed()) {
    const { bounds } = displays[targetDisplayIndex];
    const width = 680;
    liveBarWin.setBounds({
      x: Math.round(bounds.x + (bounds.width - width) / 2),
      y: bounds.y + 18,
      width,
      height: 116,
    });
    const cfg = { displayIndex: targetDisplayIndex, displayCount: displays.length, displayBounds: bounds };
    postServerAction('/pc/live/config', { displayIndex: targetDisplayIndex, displayBounds: bounds });
    void liveBarWin.webContents
      .executeJavaScript(`window.__mochiLiveConfig && window.__mochiLiveConfig(${JSON.stringify(cfg)})`)
      .catch(() => {});
  }
}

/** The emergency stop stays on until someone presses Resume, so talking to Mochi can't lift it by accident. */
function startLive(bar) {
  postServerAction('/pc/live/toggle', { active: true }, (status) => {
    if (status !== 409) return;
    if (!bar.isDestroyed()) bar.hide();
    notify('Mochi is stopped', 'Open Mochi and press Resume first.');
  });
}

function toggleLiveBar() {
  const bar = createLiveBarWindow();
  const nextActive = !bar.isVisible();
  if (nextActive) {
    ensureAllOverlayWindows();
    if (targetDisplayIndex > 0) {
      bar.showInactive();
    } else {
      bar.show();
      bar.focus();
    }
    startLive(bar);
  } else {
    bar.hide();
    postServerAction('/pc/live/toggle', { active: false });
  }
}

function toggleLiveVoiceFromShortcut() {
  const bar = createLiveBarWindow();
  if (!bar.isVisible()) {
    ensureAllOverlayWindows();
    // Always honor the user's current target display without stealing focus or jumping to screen 1
    const displays = screen.getAllDisplays();
    if (displays.length > 0) {
      const idx = targetDisplayIndex >= 0 && targetDisplayIndex < displays.length ? targetDisplayIndex : 0;
      const { bounds } = displays[idx];
      const width = 680;
      bar.setBounds({
        x: Math.round(bounds.x + (bounds.width - width) / 2),
        y: bounds.y + 18,
        width,
        height: 116,
      });
      postServerAction('/pc/live/config', { displayIndex: idx, displayBounds: bounds });
    }
    bar.showInactive();
    startLive(bar);
  }
  const trigger = () => {
    if (!bar.isDestroyed()) {
      void bar.webContents
        .executeJavaScript('window.__mochiToggleVoice && window.__mochiToggleVoice()')
        .catch(() => {});
    }
  };
  if (bar.webContents.isLoading()) {
    bar.webContents.once('did-finish-load', trigger);
  } else {
    trigger();
  }
}

function createTray() {
  const icon = loadAppIcon().resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('Mochi — Everything stays home');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: 'Open Mochi',
        click: () => void openMainWindow(),
      },
      {
        label: 'Toggle Mochi Live (Alt+Space)',
        click: () => toggleLiveBar(),
      },
      {
        label: 'Switch Live Monitor (Alt+Shift+M)',
        click: () => moveLiveBarToDisplay(targetDisplayIndex + 1),
      },
      {
        label: 'Toggle Live Voice (PageDown)',
        click: () => toggleLiveVoiceFromShortcut(),
      },
      {
        label: 'Reload',
        click: async () => {
          if (!mainWindow) return;
          await clearDesktopCaches(mainWindow);
          mainWindow.loadURL(getAppUrl());
        },
      },
      { type: 'separator' },
      {
        label: 'Quit Mochi',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('balloon-click', () => void openMainWindow());
  tray.on('click', async () => {
    if (!mainWindow) {
      await createWindow();
      return;
    }
    if (mainWindow.isVisible()) {
      mainWindow.focus();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function stopSpawnedServer() {
  if (!serverProc || !serverProc.pid) return;
  const pid = serverProc.pid;
  serverProc = null;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {}
  }
}

app.whenReady().then(async () => {
  targetDisplayIndex = getEffectiveLiveDisplayIndex();

  ipcMain.handle('mochi:get-displays', () => {
    const primary = screen.getPrimaryDisplay();
    return screen.getAllDisplays().map((d, idx) => ({
      index: idx,
      id: d.id,
      label: d.label || `Monitor ${idx + 1}`,
      isPrimary: d.id === primary.id,
      bounds: d.bounds,
      scaleFactor: d.scaleFactor,
    }));
  });
  ipcMain.handle('mochi:get-window-prefs', () => ({ ...windowPrefs }));
  ipcMain.handle('mochi:set-window-prefs', (_e, patch) => {
    if (patch && typeof patch === 'object') {
      if (typeof patch.mainDisplayIndex === 'number') windowPrefs.mainDisplayIndex = Math.max(0, Math.floor(patch.mainDisplayIndex));
      if (typeof patch.liveDisplayIndex === 'number') windowPrefs.liveDisplayIndex = Math.max(-1, Math.floor(patch.liveDisplayIndex));
      if (typeof patch.alwaysOnTop === 'boolean') {
        windowPrefs.alwaysOnTop = patch.alwaysOnTop;
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(patch.alwaysOnTop);
      }
      if (typeof patch.startMinimized === 'boolean') windowPrefs.startMinimized = patch.startMinimized;
      if (typeof patch.rememberBounds === 'boolean') windowPrefs.rememberBounds = patch.rememberBounds;
      saveWindowPrefs(windowPrefs);
      if (typeof patch.mainDisplayIndex === 'number') {
        const { display } = getResolvedDisplay(windowPrefs.mainDisplayIndex);
        if (mainWindow && !mainWindow.isDestroyed()) {
          const b = mainWindow.getBounds();
          const wa = display.workArea;
          mainWindow.setBounds({
            x: Math.round(wa.x + (wa.width - b.width) / 2),
            y: Math.round(wa.y + (wa.height - b.height) / 2),
            width: b.width,
            height: b.height,
          });
          windowPrefs.bounds = mainWindow.getBounds();
          saveWindowPrefs(windowPrefs);
        }
      }
      moveLiveBarToDisplay(getEffectiveLiveDisplayIndex());
    }
    return { ...windowPrefs };
  });
  ipcMain.handle('mochi:move-main-display', (_e, idx) => {
    const { display, index } = getResolvedDisplay(Number(idx) || 0);
    windowPrefs.mainDisplayIndex = index;
    saveWindowPrefs(windowPrefs);
    if (mainWindow && !mainWindow.isDestroyed()) {
      const b = mainWindow.getBounds();
      const wa = display.workArea;
      mainWindow.setBounds({
        x: Math.round(wa.x + (wa.width - b.width) / 2),
        y: Math.round(wa.y + (wa.height - b.height) / 2),
        width: b.width,
        height: b.height,
      });
      windowPrefs.bounds = mainWindow.getBounds();
      saveWindowPrefs(windowPrefs);
    }
    return { ok: true, index };
  });
  ipcMain.handle('mochi:move-livebar-display', (_e, idx) => {
    const num = Number(idx);
    windowPrefs.liveDisplayIndex = Number.isFinite(num) ? Math.max(-1, Math.floor(num)) : -1;
    saveWindowPrefs(windowPrefs);
    moveLiveBarToDisplay(getEffectiveLiveDisplayIndex());
    return { ok: true, index: getEffectiveLiveDisplayIndex() };
  });
  ipcMain.handle('mochi:get-pid', () => process.pid);
  // The server has already handed over to the updater and is closing itself. Forget it here, because
  // stopSpawnedServer() kills its whole process tree, which would include the updater.
  ipcMain.handle('mochi:quit-for-update', () => {
    isQuitting = true;
    serverProc = null;
    setTimeout(() => app.quit(), 300);
    return { ok: true };
  });
  ipcMain.handle('mochi:toggle-livebar', () => {
    toggleLiveBar();
    return { ok: true };
  });

  await ensureServerRunning();
  createTray();
  await createWindow();
  setTimeout(markWindowReady, 5000); // in case the window never gets as far as showing
  connectOverlayStream();

  globalShortcut.register('Alt+Space', () => toggleLiveBar());
  globalShortcut.register('Alt+Shift+M', () => moveLiveBarToDisplay(targetDisplayIndex + 1));
  globalShortcut.register('Alt+Shift+V', () => toggleLiveVoiceFromShortcut());
  globalShortcut.register('PageDown', () => toggleLiveVoiceFromShortcut());
  globalShortcut.register('CommandOrControl+Shift+K', () => {
    postServerAction('/pc/kill', {});
    postServerAction('/pc/overlay/clear', {});
    forwardOverlayEvent({ kind: 'clear' });
  });

  screen.on('display-added', syncDisplayLayout);
  screen.on('display-removed', syncDisplayLayout);
  screen.on('display-metrics-changed', syncDisplayLayout);

  // Automatic Windows lock-screen suspension
  powerMonitor.on('lock-screen', () => {
    postServerAction('/pc/live/lock', { locked: true });
    forwardOverlayEvent({ kind: 'suspended', suspended: true, reason: 'Screen locked' });
  });
  powerMonitor.on('unlock-screen', () => {
    postServerAction('/pc/live/lock', { locked: false });
    forwardOverlayEvent({ kind: 'suspended', suspended: false });
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  if (serverRestartTimer) {
    clearTimeout(serverRestartTimer);
    serverRestartTimer = null;
  }
  if (overlayReconnectTimer) {
    clearTimeout(overlayReconnectTimer);
    overlayReconnectTimer = null;
  }
  if (overlayReq) {
    overlayReq.destroy();
    overlayReq = null;
  }
  for (const ov of overlayWindows.values()) {
    if (!ov.isDestroyed()) ov.destroy();
  }
  overlayWindows.clear();
  if (liveBarWin && !liveBarWin.isDestroyed()) liveBarWin.destroy();
  stopSpawnedServer();
});

app.on('window-all-closed', () => {
  // Keep alive in system tray for scheduled briefings & reminders
});
