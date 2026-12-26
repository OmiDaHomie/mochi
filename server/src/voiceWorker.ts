import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { resolve } from 'node:path';

export interface VoiceListenResult {
  ok: boolean;
  text?: string;
  error?: string;
}

let voiceWorker: ChildProcess | null = null;
let voiceWorkerReady = false;
let voiceStdoutBuf = '';
let voicePending: {
  resolve: (r: VoiceListenResult) => void;
  timer: ReturnType<typeof setTimeout>;
} | null = null;
const voiceReadyWaiters: Array<() => void> = [];
const voiceRecordingWaiters: Array<() => void> = [];
let voiceRecording = false;

function killVoiceWorker() {
  if (voiceWorker) {
    try {
      voiceWorker.kill();
    } catch {}
    voiceWorker = null;
  }
  voiceWorkerReady = false;
  voiceStdoutBuf = '';
  if (voicePending) {
    clearTimeout(voicePending.timer);
    voicePending.resolve({ ok: false, error: 'Microphone capture cancelled.' });
    voicePending = null;
  }
}

process.on('exit', killVoiceWorker);

export function warmVoiceWorker(): boolean {
  if (voiceWorker && !voiceWorker.killed) return true;
  const voiceDir = resolve(import.meta.dirname, '..', '..', 'voice');
  const scriptPath = resolve(voiceDir, 'transcribe_once.py');
  if (!existsSync(scriptPath)) return false;

  const pythonExe = process.env.PYTHON || 'python';
  voiceWorkerReady = false;
  voiceStdoutBuf = '';
  const child = spawn(pythonExe, [scriptPath, '--worker'], {
    cwd: resolve(voiceDir, '..'),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  voiceWorker = child;

  child.stdout?.on('data', (chunk: Buffer) => {
    voiceStdoutBuf += chunk.toString('utf8');
    const lines = voiceStdoutBuf.split(/\r?\n/);
    voiceStdoutBuf = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line === 'MOCHI_READY') {
        voiceWorkerReady = true;
        const waiters = voiceReadyWaiters.splice(0);
        for (const w of waiters) w();
        console.log('[pc/listen] Warm Whisper worker ready.');
        continue;
      }
      if (line === 'MOCHI_RECORDING') {
        voiceRecording = true;
        const waiters = voiceRecordingWaiters.splice(0);
        for (const w of waiters) w();
        continue;
      }
      if (line.startsWith('MOCHI_JSON:') && voicePending) {
        const pending = voicePending;
        voicePending = null;
        clearTimeout(pending.timer);
        try {
          const parsed = JSON.parse(line.slice('MOCHI_JSON:'.length)) as VoiceListenResult;
          const out = { ok: Boolean(parsed.ok), text: parsed.text, error: parsed.error };
          console.log('[pc/listen] Result:', out);
          pending.resolve(out);
        } catch {
          pending.resolve({ ok: false, error: 'Invalid transcript payload.' });
        }
      }
    }
  });

  child.on('exit', () => {
    if (voiceWorker === child) {
      voiceWorker = null;
      voiceWorkerReady = false;
    }
    const waiters = voiceReadyWaiters.splice(0);
    for (const w of waiters) w();
    if (voicePending) {
      const pending = voicePending;
      voicePending = null;
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: 'Voice worker exited unexpectedly.' });
    }
  });
  return true;
}

async function ensureVoiceWorkerReady(): Promise<boolean> {
  if (!warmVoiceWorker() || !voiceWorker?.stdin) return false;
  if (!voiceWorkerReady) {
    await new Promise<void>((r) => {
      const t = setTimeout(r, 15_000);
      voiceReadyWaiters.push(() => {
        clearTimeout(t);
        r();
      });
    });
  }
  return Boolean(voiceWorker && voiceWorker.stdin && voiceWorkerReady);
}

export async function startManualVoiceRecording(): Promise<{ ok: boolean; recording?: boolean; error?: string }> {
  if (!(await ensureVoiceWorkerReady())) {
    return { ok: false, error: 'Voice worker failed to initialize.' };
  }
  const waitRec = new Promise<void>((r) => {
    const t = setTimeout(r, 3000);
    voiceRecordingWaiters.push(() => {
      clearTimeout(t);
      r();
    });
  });
  voiceWorker!.stdin!.write('start\n');
  await waitRec;
  return { ok: true, recording: true };
}

export async function stopManualVoiceRecording(): Promise<VoiceListenResult> {
  if (!voiceWorker || !voiceWorker.stdin || !voiceWorkerReady) {
    voiceRecording = false;
    return { ok: false, error: 'Voice worker not running.' };
  }
  voiceRecording = false;
  if (voicePending) {
    return { ok: false, error: 'Already transcribing.' };
  }
  return new Promise<VoiceListenResult>((resolvePromise) => {
    const timer = setTimeout(() => {
      if (voicePending) {
        voicePending = null;
        killVoiceWorker();
        resolvePromise({ ok: false, error: 'Transcription timed out.' });
      }
    }, 25_000);
    voicePending = { resolve: resolvePromise, timer };
    voiceWorker!.stdin!.write('stop\n');
  });
}

export async function listenWithWarmWorker(res: ServerResponse): Promise<VoiceListenResult> {
  if (!warmVoiceWorker() || !voiceWorker?.stdin) {
    return { ok: false, error: 'Local voice script not found.' };
  }
  if (!voiceWorkerReady) {
    await new Promise<void>((r) => {
      const t = setTimeout(r, 15_000);
      voiceReadyWaiters.push(() => {
        clearTimeout(t);
        r();
      });
    });
  }
  if (!voiceWorker || !voiceWorker.stdin || !voiceWorkerReady) {
    return { ok: false, error: 'Voice worker failed to initialize.' };
  }
  if (voicePending) {
    return { ok: false, error: 'Already listening.' };
  }

  return new Promise<VoiceListenResult>((resolvePromise) => {
    const timer = setTimeout(() => {
      if (voicePending) {
        voicePending = null;
        killVoiceWorker();
        resolvePromise({ ok: false, error: 'Microphone capture timed out.' });
      }
    }, 25_000);

    voicePending = { resolve: resolvePromise, timer };
    res.on('close', () => {
      if (!res.writableEnded && voicePending) {
        killVoiceWorker();
      }
    });
    voiceWorker!.stdin!.write('listen\n');
  });
}

export function isVoiceRecording(): boolean {
  return voiceRecording;
}
