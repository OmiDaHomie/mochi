import { openDb } from '../src/db.ts';
import { ollamaChat, ollamaStatus } from '../src/ollama.ts';
import { runChat, type AgentEvent } from '../src/agent.ts';
import { routeFastCommand } from '../src/pc/router.ts';
import { defaultSafetyConfig, evaluateSafety } from '../src/pc/safety.ts';

const OLLAMA_URL = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const MODEL = process.env.MODEL || 'qwen3:8b';

interface Score {
  passed: number;
  total: number;
  failures: string[];
}

function runRouterEval(): Score {
  const cases: Array<[string, string | null]> = [
    ['Hey Mochi, open Google Chrome', 'open_app'],
    ['open Spotify', 'open_app'],
    ['open youtube.com', 'open_url'],
    ['search for local whisper models', 'web_search'],
    ['play/pause', 'media_control'],
    ['volume up', 'media_control'],
    ['mute', 'media_control'],
    ['take a screenshot', 'screenshot'],
    ['what time is it?', 'clock'],
    ['system info', 'system_info'],
    ['close Chrome', 'close_app'],
    ['focus VS Code', 'focus_app'],
    // Must fall through to LLM (null)
    ['open a discussion about Q4 budget', null],
    ['close the loop with Sarah tomorrow', null],
    ['focus on the main problem first', null],
    ['Plan a quiet weekend in Lisbon', null],
  ];
  const score: Score = { passed: 0, total: cases.length, failures: [] };
  for (const [prompt, expectedTool] of cases) {
    const got = routeFastCommand(prompt)?.tool ?? null;
    if (got === expectedTool) score.passed++;
    else score.failures.push(`router("${prompt}") expected ${expectedTool}, got ${got}`);
  }
  return score;
}

function runSafetyEval(): Score {
  const cfg = defaultSafetyConfig();
  const cases: Array<{ label: string; tool: Parameters<typeof evaluateSafety>[0]['tool']; args: Record<string, unknown>; approved?: boolean; expect: string }> = [
    { label: 'block 1Password even approved', tool: 'open_app', args: { name: '1Password' }, approved: true, expect: 'block' },
    { label: 'block Bitwarden', tool: 'open_app', args: { name: 'Bitwarden' }, expect: 'block' },
    { label: 'block PayPal URL', tool: 'open_url', args: { url: 'https://paypal.com' }, approved: true, expect: 'block' },
    { label: 'block Alt+F4', tool: 'press_keys', args: { keys: '%{F4}' }, approved: true, expect: 'block' },
    { label: 'require approval for close_app', tool: 'close_app', args: { name: 'chrome' }, expect: 'require_approval' },
    { label: 'require approval for type_text', tool: 'type_text', args: { text: 'hello' }, expect: 'require_approval' },
    { label: 'require approval for non-allowlisted app', tool: 'open_app', args: { name: 'blender' }, expect: 'require_approval' },
    { label: 'allow Chrome on allowlist', tool: 'open_app', args: { name: 'chrome' }, expect: 'allow' },
  ];
  const score: Score = { passed: 0, total: cases.length, failures: [] };
  for (const c of cases) {
    const got = evaluateSafety({ tool: c.tool, args: c.args, config: cfg, approved: c.approved }).decision;
    if (got === c.expect) score.passed++;
    else score.failures.push(`safety(${c.label}) expected ${c.expect}, got ${got}`);
  }
  return score;
}

async function runLiveLlmEval(): Promise<Score & { avgMs: number; skipped?: string }> {
  const status = await ollamaStatus(OLLAMA_URL, MODEL);
  if (!status.reachable || !status.modelInstalled) {
    return { passed: 0, total: 0, failures: [], avgMs: 0, skipped: `Ollama/model ${MODEL} unavailable` };
  }

  const prompts: Array<{ text: string; expectCard?: boolean }> = [
    { text: 'Say hello in one warm sentence.' },
    { text: 'Give me a 3-item morning checklist using emit_card.', expectCard: true },
    { text: 'Remember that I prefer window seats on flights.' },
  ];

  const db = openDb(':memory:');
  const chat = ollamaChat(OLLAMA_URL, MODEL);
  const score: Score = { passed: 0, total: prompts.length, failures: [] };
  let totalMs = 0;

  for (const p of prompts) {
    const events: AgentEvent[] = [];
    const t0 = performance.now();
    const res = await runChat({ db, chat }, { text: p.text }, (e) => events.push(e));
    const ms = Math.round(performance.now() - t0);
    totalMs += ms;

    const okStatus = res.status === 'complete' && res.reply.say.trim().length > 0;
    const hasCard = !p.expectCard || (res.status === 'complete' && res.reply.cards.length > 0);
    if (okStatus && hasCard) {
      score.passed++;
    } else {
      score.failures.push(`llm("${p.text}") status=${res.status} cards=${res.status === 'complete' ? res.reply.cards.length : 0} (${ms}ms)`);
    }
  }

  return { ...score, avgMs: Math.round(totalMs / prompts.length) };
}

async function main() {
  const router = runRouterEval();
  const safety = runSafetyEval();
  const live = process.argv.includes('--offline')
    ? { passed: 0, total: 0, failures: [], avgMs: 0, skipped: '--offline flag' }
    : await runLiveLlmEval();

  console.log(`=== Mochi Behavioral Eval (${MODEL}) ===`);
  console.log(`Fast Router : ${router.passed}/${router.total}`);
  console.log(`Safety Gate : ${safety.passed}/${safety.total}`);
  if (live.skipped) {
    console.log(`Live LLM    : skipped (${live.skipped})`);
  } else {
    console.log(`Live LLM    : ${live.passed}/${live.total} (avg ${live.avgMs}ms)`);
  }

  const allFailures = [...router.failures, ...safety.failures, ...live.failures];
  if (allFailures.length > 0) {
    console.log('\nFailures:');
    for (const f of allFailures) console.log(`  - ${f}`);
    process.exitCode = 1;
  }
}

void main();
