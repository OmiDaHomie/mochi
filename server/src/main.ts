import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { ollamaChat } from './ollama.ts';
import { startProactiveScheduler } from './proactive.ts';
import { createApp, warmVoiceWorker } from './server.ts';
import { isTelegramConfigured, startTelegramPolling } from './telegram.ts';

let config;
try {
  config = loadConfig();
} catch (e) {
  console.error(`Refusing to start: ${(e as Error).message}`);
  process.exit(1);
}

const db = openDb(config.dbPath);
const deps = { db, chat: ollamaChat(config.ollamaUrl, config.model) };
const app = createApp(deps, config);
const scheme = config.tlsCert && config.tlsKey ? 'https' : 'http';
app.listen(config.port, config.bind, () => {
  console.log(`Mochi server on ${scheme}://${config.bind}:${config.port} (model ${config.model}, ollama ${config.ollamaUrl})`);
  if (!config.deviceToken) console.log('No DEVICE_TOKEN set: auth disabled (localhost only).');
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
