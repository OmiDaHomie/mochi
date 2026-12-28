import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { MOCHI_V3_SYSTEM_PROMPT } from './agent.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { ollamaChat, unloadModel, warmOllama } from './ollama.ts';
import { updateLiveConfig } from './pc/overlayBus.ts';
import { defaultSafetyConfig } from './pc/safety.ts';
import { createLoyal, LOYAL_MODEL } from './loyal.ts';
import { createPhoneAccess } from './phoneAccess.ts';
import { startProactiveScheduler } from './proactive.ts';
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

const db = openDb(config.dbPath);
// Always instantiate Loyal controller so Settings can hot-switch between Loyal 6GB and Ollama models.
const loyal = createLoyal({ rules: MOCHI_V3_SYSTEM_PROMPT });
const { ollamaUrl, model: envModel } = config;
const settings = createSettings(process.env.SETTINGS_PATH || resolve(import.meta.dirname, '..', 'settings.json'));
const saved = settings.get();
// The model picked in Settings, unless MODEL in server/.env has changed since.
let model = (saved.modelInsteadOf === envModel && saved.model) || envModel;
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
const safetyConfig = {
  ...defaultSafetyConfig(),
  ...(saved.allowlist ? { allowlist: saved.allowlist } : {}),
  ...(saved.trustedTools ? { trustedTools: saved.trustedTools } : {}),
  ...(saved.turboMode ? { turboMode: true } : {}),
  ...(saved.appPermissions ? { appPermissions: saved.appPermissions } : {}),
};
if (saved.controlMode) updateLiveConfig({ controlMode: saved.controlMode });
const deps = {
  db,
  chat: (args: Parameters<typeof ollamaChatFn>[0]) =>
    model === LOYAL_MODEL ? loyal.chat(args) : ollamaChatFn(args),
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
  settings,
  setModel,
  warmModel: () => (model === LOYAL_MODEL ? loyal.warm() : warmOllama(ollamaUrl, model)),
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
  if (process.env.VOICE_PREWARM !== '0') {
    warmVoiceWorker();
  }
});
