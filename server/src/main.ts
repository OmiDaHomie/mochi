import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { ollamaChat } from './ollama.ts';
import { createLoyal, LOYAL_MODEL } from './loyal.ts';
import { createPhoneAccess } from './phoneAccess.ts';
import { startProactiveScheduler } from './proactive.ts';
import { createApp } from './server.ts';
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
// Ollama can't load Loyal 6GB yet, so Mochi runs its engine itself.
const loyal = config.model === LOYAL_MODEL ? createLoyal() : undefined;
const deps = { db, chat: loyal?.chat ?? ollamaChat(config.ollamaUrl, config.model) };
const phoneAccess = createPhoneAccess({ port: config.port + 1, publicHost: config.publicHost });
const app = createApp(deps, { ...config, phoneAccess, modelStatus: loyal?.status });
const scheme = config.tlsCert && config.tlsKey ? 'https' : 'http';
app.listen(config.port, config.bind, () => {
  console.log(`Mochi server on ${scheme}://${config.bind}:${config.port} (model ${config.model}${loyal ? '' : `, ollama ${config.ollamaUrl}`})`);
  if (!config.deviceToken) console.log('No DEVICE_TOKEN set: auth disabled (localhost only).');
  void phoneAccess.resume();
  if (process.env.PROACTIVE_ENABLED !== '0') {
    startProactiveScheduler(deps);
    console.log('Proactive scheduler active (08:00 briefing + 15m conflict watcher).');
  }
  if (isTelegramConfigured()) {
    startTelegramPolling(deps);
    console.log('Telegram bot polling active.');
  }
  if (process.env.VOICE_PREWARM !== '0') {
    warmVoiceWorker();
  }
});
