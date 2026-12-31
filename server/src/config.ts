import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DEFAULT_MODEL } from './defaultModel.ts';

export interface Config {
  ollamaUrl: string;
  model: string;
  port: number;
  bind: string;
  publicHost?: string;
  deviceToken: string | null;
  corsOrigin: string;
  dbPath: string;
  staticDir?: string;
  tlsCert?: string;
  tlsKey?: string;
}

function loadOrCreateLocalToken(tokenPath: string): string {
  if (existsSync(tokenPath)) {
    const existing = readFileSync(tokenPath, 'utf8').trim();
    if (existing.length >= 16) return existing;
  }
  const generated = randomBytes(32).toString('hex');
  writeFileSync(tokenPath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const bind = env.BIND || '127.0.0.1';
  const port = Number(env.PORT || 8787);
  let deviceToken = env.DEVICE_TOKEN?.trim() || null;

  if (!deviceToken && bind !== '127.0.0.1') {
    throw new Error(`DEVICE_TOKEN is required when BIND is not 127.0.0.1 (BIND=${bind}).`);
  }
  if (!deviceToken && env.ALLOW_NO_AUTH !== '1') {
    const tokenPath = env.DEVICE_TOKEN_PATH || '.device-token';
    deviceToken = loadOrCreateLocalToken(tokenPath);
  }

  const tlsCert = env.TLS_CERT?.trim() || undefined;
  const tlsKey = env.TLS_KEY?.trim() || undefined;
  if ((tlsCert && !tlsKey) || (!tlsCert && tlsKey)) {
    throw new Error('TLS_CERT and TLS_KEY must both be set to enable HTTPS.');
  }
  const scheme = tlsCert && tlsKey ? 'https' : 'http';

  return {
    ollamaUrl: (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, ''),
    model: env.MODEL || DEFAULT_MODEL,
    port,
    bind,
    publicHost: env.PUBLIC_HOST?.trim() || undefined,
    deviceToken,
    corsOrigin: env.CORS_ORIGIN || `${scheme}://${bind}:${port}`,
    dbPath: env.DB_PATH || 'muse.db',
    staticDir: env.STATIC_DIR || '../dist',
    tlsCert,
    tlsKey,
  };
}
