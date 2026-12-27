/**
 * Checks an installed Loyal 6GB end to end, through the same code Mochi uses: the engine starts, Mochi's full
 * prompt fits, the model picks a tool, reads its result, and unloads. Usage (in server/): npx tsx scripts/loyal-check.ts
 */
import { runChat } from '../src/agent.ts';
import { openDb } from '../src/db.ts';
import { createLoyal } from '../src/loyal.ts';

const loyal = createLoyal();
let failed = false;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
  if (!ok) failed = true;
};
const seconds = (t0: number) => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

try {
  let t0 = Date.now();
  await loyal.ready();
  check('engine starts', true, seconds(t0));

  t0 = Date.now();
  const plain = await loyal.chat({ messages: [{ role: 'user', content: 'Reply with only the word: tea' }], tools: false });
  check('answers', /tea/i.test(plain.content), `${JSON.stringify(plain.content.slice(0, 120))} in ${seconds(t0)}`);

  t0 = Date.now();
  const db = openDb(':memory:');
  const used: string[] = [];
  const result = await runChat(
    {
      db,
      chat: async (req) => {
        const msg = await loyal.chat(req);
        for (const c of msg.tool_calls ?? []) used.push(`${c.function.name}(${JSON.stringify(c.function.arguments)})`);
        return msg;
      },
    },
    { text: 'Add a task: renew my passport.' },
    () => {},
  );
  check('picks the right tool with the full Mochi prompt', used.some((u) => u.startsWith('add_task(') && /passport/i.test(u)), used.join(', '));
  check('the tool ran', JSON.stringify(db.prepare('SELECT * FROM tasks').all()).toLowerCase().includes('passport'));
  check('finishes the reply', result.status === 'complete', `${result.status === 'complete' ? result.reply.say : result.status} (${seconds(t0)})`);
} catch (e) {
  check('no errors', false, (e as Error).message);
} finally {
  loyal.stop();
}
process.exit(failed ? 1 : 0);
