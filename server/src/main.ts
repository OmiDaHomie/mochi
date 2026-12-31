import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { MOCHI_V3_SYSTEM_PROMPT } from './agent.ts';
import { loadConfig } from './config.ts';
import { answersAfterTool, DEFAULT_MODEL, OLD_DEFAULT_MODEL, pullModel, switchToDefault } from './defaultModel.ts';
import { backUp, openDbOrRestore } from './backup.ts';
import { startGameWatch } from './gameWatch.ts';
import { getNotebookPath } from './notebook.ts';
import { isLoaded, isOpenAiCompatUrl, ollamaChat, ollamaStatus, startOllama, unloadModel, warmOllama } from './ollama.ts';
import { updateLiveConfig } from './pc/overlayBus.ts';
import { runPowerShell } from './pc/psWorker.ts';
import { defaultSafetyConfig } from './pc/safety.ts';
import { createLoyal, LOYAL_MODEL } from './loyal.ts';
import { createPhoneAccess } from './phoneAccess.ts';
import { startProactiveScheduler } from './proactive.ts';
import { createReminder } from './reminders.ts';
import { createReplyLog } from './replyLog.ts';
import { createApp } from './server.ts';
import { createSettings } from './settings.ts';
import { isTelegramConfigured, startTelegramPolling } from './telegram.ts';
import { warmVoiceWorker } from './voiceWorker.ts';

// Settings from server/.env; anything already set in the environment wins.
const envFile = resolve(import.meta.dirname, '..', '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

let config;
try {
  config = loadConfig();
} catch (e) {
  console.error(`Refusing to start: ${(e as Error).message}`);
  process.exit(1);
}

const backupDir = resolve(dirname(resolve(config.dbPath)), 'backups');
const { db, repaired } = openDbOrRestore(config.dbPath, backupDir);
if (repaired) {
  console.error(repaired);
  // As a reminder, because those ring on every device and stay in the list.
  createReminder(db, { title: repaired, trigger_at: Date.now() });
}
// Always instantiate Loyal controller so Settings can hot-switch between Loyal 6GB and Ollama models.
const loyal = createLoyal({ rules: MOCHI_V3_SYSTEM_PROMPT });
const { ollamaUrl, model: envModel } = config;
const settingsPath = process.env.SETTINGS_PATH || resolve(import.meta.dirname, '..', 'settings.json');
const settings = createSettings(settingsPath);
const saved = settings.get();
// The model picked in Settings, unless MODEL in server/.env has changed since.
// Without MODEL, a pick made under the old default still counts.
const sameDefault = saved.modelInsteadOf === envModel || (!process.env.MODEL && saved.modelInsteadOf === OLD_DEFAULT_MODEL);
let model = (sameDefault && saved.model) || envModel;
/** Percent done while the default model is being downloaded. */
let downloading: number | null = null;
const ollamaChatFn = ollamaChat(ollamaUrl, () => model);
const setModel = (next: string) => {
  if (next === model) return;
  if (model === LOYAL_MODEL) {
    loyal.stop();
  } else {
    void unloadModel(ollamaUrl, model);
  }
  model = next;
  settings.set({ model: next, modelInsteadOf: envModel });
};
const installed = async (name: string) => (await ollamaStatus(ollamaUrl, name)).modelInstalled;
const ollamaReady = async () => (await ollamaStatus(ollamaUrl, DEFAULT_MODEL)).reachable || (await startOllama(ollamaUrl));

/** Loyal 6GB is no longer the default. It keeps answering until its replacement is downloaded and tested. */
async function replaceLoyal(): Promise<void> {
  try {
    const switched = await switchToDefault({
      stillWanted: () => model === LOYAL_MODEL,
      ready: ollamaReady,
      installed: () => installed(DEFAULT_MODEL),
      pull: async () => {
        downloading = 0;
        await pullModel(ollamaUrl, DEFAULT_MODEL, (percent) => (downloading = percent));
      },
      works: () => using(() => answersAfterTool(ollamaChat(ollamaUrl, DEFAULT_MODEL))),
      use: () => setModel(DEFAULT_MODEL),
    });
    settings.set({ loyalReplaced: true });
    if (switched) createReminder(db, { title: `Mochi now uses ${DEFAULT_MODEL} instead of Loyal 6GB.`, trigger_at: Date.now() });
  } catch (e) {
    const reason = (e as Error).message;
    console.error(`Could not switch to ${DEFAULT_MODEL}: ${reason}`);
    createReminder(db, { title: `Mochi still uses Loyal 6GB. ${reason} I'll try again next time Mochi starts.`, trigger_at: Date.now() });
  } finally {
    downloading = null;
  }
}

/** Someone who never chose a model has the old default installed, so that one goes on working. */
async function keepOldDefault(): Promise<void> {
  if (!(await ollamaReady()) || (await installed(DEFAULT_MODEL)) || !(await installed(OLD_DEFAULT_MODEL))) return;
  if (model === DEFAULT_MODEL) model = OLD_DEFAULT_MODEL;
}

const safetyConfig = {
  ...defaultSafetyConfig(),
  ...(saved.allowlist ? { allowlist: saved.allowlist } : {}),
  ...(saved.trustedTools ? { trustedTools: saved.trustedTools } : {}),
  ...(saved.turboMode ? { turboMode: true } : {}),
  ...(saved.appPermissions ? { appPermissions: saved.appPermissions } : {}),
};
if (saved.controlMode) updateLiveConfig({ controlMode: saved.controlMode });
/** So a game never takes the model away in the middle of an answer. */
const use = { active: 0, last: 0 };
async function using<T>(work: () => Promise<T>): Promise<T> {
  use.active++;
  try {
    return await work();
  } finally {
    use.active--;
    use.last = Date.now();
  }
}
const deps = {
  db,
  chat: (args: Parameters<typeof ollamaChatFn>[0]) =>
    using(() => (model === LOYAL_MODEL ? loyal.chat(args) : ollamaChatFn(args))),
  safetyConfig,
  onReply: createReplyLog(resolve(import.meta.dirname, '..', 'logs', 'replies.log'), () => model),
};
const phoneAccess = createPhoneAccess({ port: config.port + 1, publicHost: config.publicHost });
const app = createApp(deps, {
  ...config,
  get model() {
    return model;
  },
  phoneAccess,
  get modelStatus() {
    return model === LOYAL_MODEL ? loyal.status : undefined;
  },
  loyalStatus: loyal.status,
  modelDownload: () => (downloading === null ? undefined : { name: DEFAULT_MODEL, percent: downloading }),
  settings,
  setModel,
  warmModel: () => using(() => (model === LOYAL_MODEL ? loyal.warm() : warmOllama(ollamaUrl, model))),
});
const scheme = config.tlsCert && config.tlsKey ? 'https' : 'http';
app.listen(config.port, config.bind, () => {
  console.log(`Mochi server on ${scheme}://${config.bind}:${config.port} (model ${model}${loyal ? '' : `, ollama ${config.ollamaUrl}`})`);
  if (!config.deviceToken) console.log('No DEVICE_TOKEN set: auth disabled (localhost only).');
  void phoneAccess.resume();
  if (process.env.PROACTIVE_ENABLED !== '0') {
    startProactiveScheduler(deps);
    console.log(`Reminders and calendar notices are on${process.env.MORNING_BRIEFING === '1' ? ', with a morning briefing at 08:00' : ''}.`);
  }
  if (isTelegramConfigured()) {
    startTelegramPolling(deps);
    console.log('Telegram bot polling active.');
  }
  const daily = () => {
    try {
      const file = backUp(db, backupDir, { alsoCopy: [resolve(getNotebookPath()), settingsPath] });
      if (file) console.log(`Backed up to ${file}`);
    } catch (e) {
      console.error(`Backup failed: ${(e as Error).message}`);
    }
  };
  if (model === LOYAL_MODEL && !saved.loyalReplaced) void replaceLoyal();
  // Not using Loyal now, so if it is chosen from here on, that is on purpose.
  if (model !== LOYAL_MODEL && !saved.loyalReplaced) settings.set({ loyalReplaced: true });
  if (!process.env.MODEL && model === DEFAULT_MODEL) void keepOldDefault();
  daily();
  setInterval(daily, 60 * 60_000).unref();
  if (process.platform === 'win32' && process.env.FREE_GPU_FOR_GAMES !== '0') {
    startGameWatch({
      run: runPowerShell,
      loaded: async () =>
        model === LOYAL_MODEL ? loyal.loaded() : !isOpenAiCompatUrl(ollamaUrl) && (await isLoaded(ollamaUrl, model)) === true,
      free: () => (model === LOYAL_MODEL ? loyal.stop() : unloadModel(ollamaUrl, model)),
      busy: () => use.active > 0,
      lastUsed: () => use.last,
    });
  }
  if (process.env.VOICE_PREWARM !== '0') {
    warmVoiceWorker();
  }
});
