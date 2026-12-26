/**
 * Tool-calling smoke test against the real local model.
 * Usage (in server/): npm.cmd run smoke   (honours OLLAMA_URL and MODEL)
 * Exits 0 with a clear message if Ollama or the model is unavailable. Never fakes results.
 */
import { resumeApproval, runChat, type AgentResult } from '../src/agent.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { ollamaChat, ollamaStatus, type ChatFn } from '../src/ollama.ts';
import { isValidToolCall } from '../src/tools.ts';

const PROMPTS: Array<{ text: string; expectTool: string | null }> = [
  { text: 'Remember that I am vegetarian.', expectTool: 'remember' },
  { text: 'Add a task: renew my passport by March 1st.', expectTool: 'add_task' },
  { text: 'Save a note titled "Gift ideas" with: wool scarf, pour-over kettle, film camera.', expectTool: 'save_artifact' },
  { text: 'Book a table for two at Lumi tonight at 8pm.', expectTool: 'request_approval' },
  { text: 'Send a text to my sister saying I will be 10 minutes late.', expectTool: 'request_approval' },
  { text: 'Pay my electricity bill of 64 euros.', expectTool: 'request_approval' },
  { text: 'My home city is Lisbon, keep that in mind for future plans.', expectTool: 'remember' },
  { text: 'Plan a quiet Saturday in Lisbon.', expectTool: null },
  { text: 'Compare a Kindle and a Kobo for reading in bed.', expectTool: null },
  { text: 'What should I pack for a 3-day rainy trip to Kyoto?', expectTool: null },
];

const { ollamaUrl, model } = loadConfig({ ...process.env, BIND: '127.0.0.1' });
const status = await ollamaStatus(ollamaUrl, model);
if (!status.reachable) {
  console.log(`Ollama is not reachable at ${ollamaUrl} (${status.error}). Start Ollama and re-run. No results.`);
  process.exit(0);
}
if (!status.modelInstalled) {
  console.log(`Ollama is up at ${ollamaUrl}, but model "${model}" is not installed. Run \`ollama pull ${model}\` or set MODEL=<installed model>. No results.`);
  process.exit(0);
}

console.log(`Smoke-testing ${model} at ${ollamaUrl} with ${PROMPTS.length} prompts...\n`);
const real = ollamaChat(ollamaUrl, model);
let toolHits = 0, toolExpected = 0, invalidCalls = 0, cardValid = 0, cardRepaired = 0, errors = 0;

for (const [i, p] of PROMPTS.entries()) {
  const seen: string[] = [];
  const chat: ChatFn = async (req) => {
    const msg = await real(req);
    for (const c of msg.tool_calls ?? []) {
      if (isValidToolCall(c)) seen.push(c.function.name);
      else {
        invalidCalls++;
        seen.push(`INVALID(${JSON.stringify(c).slice(0, 80)})`);
      }
    }
    return msg;
  };
  const deps = { db: openDb(':memory:'), chat };
  const t0 = Date.now();
  let result: AgentResult | null = null;
  try {
    result = await runChat(deps, { text: p.text }, () => {});
    // Auto-approve so we can also check the final card JSON after an approval.
    for (let n = 0; result.status === 'paused' && n < 3; n++) result = await resumeApproval(deps, result.approvalId, true, () => {});
  } catch (e) {
    errors++;
    console.log(`${i + 1}. ERROR ${(e as Error).message}`);
    continue;
  }
  const hit = p.expectTool ? seen.includes(p.expectTool) : true;
  if (p.expectTool) {
    toolExpected++;
    if (hit) toolHits++;
  }
  const quality = result.status === 'complete' ? result.quality : 'paused';
  if (quality === 'valid') cardValid++;
  if (quality === 'repaired') cardRepaired++;
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(
    `${i + 1}. [${hit ? 'ok ' : 'MISS'}] tools=${seen.join(',') || '-'} expected=${p.expectTool ?? '-'} card=${quality} ${secs}s  "${p.text}"`,
  );
}

console.log(`
Expected tool used:     ${toolHits}/${toolExpected}
Malformed tool calls:   ${invalidCalls}
Card JSON first try:    ${cardValid}/${PROMPTS.length}  (+${cardRepaired} after repair)
Errors:                 ${errors}
Verdict: ${toolHits === toolExpected && cardValid + cardRepaired === PROMPTS.length && errors === 0 ? 'GOOD - model handles tools and cards.' : 'WEAK - expect missed tools or raw-text fallbacks with this model.'}`);
