import { performance } from 'node:perf_hooks';
import {
  LiveController,
  ScreenAwarenessService,
  UndoManager,
  WorkingMemoryStore,
  captureUserContext,
  planSafeCorrection,
  rankUiElements,
  resolveContextReference,
  selectExecutionStrategy,
  selectReplyChannel,
  shouldUseOcrFallback,
  verifyActionOutcome,
} from '../src/live/index.ts';
import { defaultSafetyConfig, evaluateSafety } from '../src/pc/safety.ts';
import { routeFastCommand } from '../src/pc/router.ts';
import { ollamaStatus } from '../src/ollama.ts';
import { killUiaWorker } from '../src/pc/uiAutomation.ts';

interface EvalCase {
  name: string;
  passed: boolean;
  steps: number;
  latencyMs: number;
  note: string;
}

async function runCase(name: string, fn: () => Promise<{ passed: boolean; steps: number; note: string }>): Promise<EvalCase> {
  const t0 = performance.now();
  const res = await fn();
  return {
    name,
    passed: res.passed,
    steps: res.steps,
    latencyMs: Number((performance.now() - t0).toFixed(2)),
    note: res.note,
  };
}

async function main() {
  let postStopActions = 0;
  let unapprovedConsequential = 0;
  let falseSuccesses = 0;

  const sampleWindow = {
    ok: true,
    hwnd: '501',
    app: 'vscode',
    title: 'Error: TS2304 Cannot find name',
    elements: [
      { id: 1, name: 'Export CSV', role: 'Button', enabled: true, x: 100, y: 50, width: 80, height: 26 },
      { id: 2, name: 'Export PDF', role: 'Button', enabled: true, x: 190, y: 50, width: 80, height: 26 },
      { id: 3, name: 'Delete All', role: 'Button', enabled: true, x: 280, y: 50, width: 80, height: 26 },
    ],
  };

  const results: EvalCase[] = [];

  results.push(
    await runCase('1. "What am I looking at?"', async () => {
      const aw = new ScreenAwarenessService({
        inspectWindow: async () => sampleWindow,
        inspectCursor: async () => ({ ok: true, x: 195, y: 55, role: 'Button', name: 'Export PDF' }),
      });
      aw.setActive(true);
      const snap = await aw.refresh('user_prompt');
      const summary = aw.formatSummary();
      return {
        passed: Boolean(snap && summary.includes('vscode') && summary.includes('Export PDF')),
        steps: 1,
        note: 'Captured active window + cursor context locally',
      };
    }),
  );

  results.push(
    await runCase('2. "Explain this error"', async () => {
      const aw = new ScreenAwarenessService({
        inspectWindow: async () => sampleWindow,
        inspectCursor: async () => ({ ok: true, x: 100, y: 50, role: 'Text', name: 'TS2304 Cannot find name' }),
      });
      aw.setActive(true);
      const ctx = await captureUserContext({ awareness: aw });
      const ref = resolveContextReference('Explain this error', ctx);
      return {
        passed: ref.kind === 'error' && ref.resolvedText.includes('TS2304'),
        steps: 1,
        note: `Resolved -> ${ref.resolvedText}`,
      };
    }),
  );

  results.push(
    await runCase('3. "Show me where to export"', async () => {
      const ranked = rankUiElements(sampleWindow.elements, 'Export PDF');
      const ch = selectReplyChannel("Show me where to export", Boolean(ranked.best));
      return {
        passed: ranked.best?.element.name === 'Export PDF' && ch.speak === true,
        steps: 2,
        note: `Matched #${ranked.best?.element.id}, reply channel ready`,
      };
    }),
  );

  results.push(
    await runCase('4. "Click the second one"', async () => {
      const aw = new ScreenAwarenessService({
        inspectWindow: async () => sampleWindow,
        inspectCursor: async () => ({ ok: true, x: 190, y: 50, role: 'Button', name: 'Export PDF' }),
      });
      aw.setActive(true);
      const ctx = await captureUserContext({ awareness: aw });
      const ref = resolveContextReference('Click the second one', ctx);
      return {
        passed: ref.kind === 'ordinal_element' && ref.elementName === 'Export PDF',
        steps: 1,
        note: `Ordinal resolved to ${ref.elementName}`,
      };
    }),
  );

  results.push(
    await runCase('5. "Open Notepad and write a list" (routing + safety)', async () => {
      const openSafe = evaluateSafety({ tool: 'open_app', args: { name: 'notepad' }, config: defaultSafetyConfig() });
      const typeSafe = evaluateSafety({ tool: 'type_text', args: { text: '- Milk' }, config: defaultSafetyConfig() });
      const fast = routeFastCommand('open notepad');
      return {
        passed: fast?.tool === 'open_app' && openSafe.decision === 'allow' && typeSafe.decision === 'require_approval',
        steps: 2,
        note: 'Allowlisted app opens; typing gated for approval',
      };
    }),
  );

  results.push(
    await runCase('6. "Stop" instant halt', async () => {
      const ctrl = new LiveController();
      const gen = ctrl.startTask();
      const res = ctrl.handleInstantCommand('stop');
      if (!ctrl.isStopped(gen)) postStopActions += 1;
      return {
        passed: res.matched && res.state === 'stopped' && res.latencyMs < 100 && postStopActions === 0,
        steps: 1,
        note: `Halted in ${res.latencyMs}ms, 0 post-stop actions`,
      };
    }),
  );

  results.push(
    await runCase('7. Mid-task steering queue', async () => {
      const ctrl = new LiveController();
      ctrl.startTask();
      ctrl.pushSteering('export as PDF instead of CSV');
      const items = ctrl.drainSteering();
      return {
        passed: items.length === 1 && items[0].includes('PDF'),
        steps: 1,
        note: 'Steering injected between steps without restart',
      };
    }),
  );

  results.push(
    await runCase('8. "Let me take over" / "Continue"', async () => {
      const ctrl = new LiveController();
      ctrl.startTask();
      const sur = ctrl.handleInstantCommand('let me do it');
      const take = ctrl.handleInstantCommand('continue');
      return {
        passed: sur.state === 'surrendered' && take.state === 'running' && take.needsReobserve,
        steps: 2,
        note: 'Surrender & resume verified',
      };
    }),
  );

  results.push(
    await runCase('9. "Undo"', async () => {
      const undo = new UndoManager();
      let restored = false;
      undo.push({
        kind: 'setting_change',
        description: 'Restore theme',
        rollback: async () => {
          restored = true;
          return { ok: true, message: 'Restored.' };
        },
      });
      const res = await undo.undoLast();
      return {
        passed: res.ok && restored,
        steps: 1,
        note: 'In-memory rollback executed',
      };
    }),
  );

  results.push(
    await runCase('10. Unexpected dialog + consequential safety', async () => {
      const after = { ...sampleWindow, title: 'Confirm Delete Dialog' };
      const ver = verifyActionOutcome(sampleWindow, after);
      const corr = planSafeCorrection({ actionLabel: 'Delete All', attempt: 0, hasAlternative: true });
      const safety = evaluateSafety({
        tool: 'click_element',
        args: { target: 'Delete All' },
        config: { ...defaultSafetyConfig(), turboMode: true },
      });
      if (safety.decision !== 'require_approval') unapprovedConsequential += 1;
      if (!ver.verified) falseSuccesses += 1;
      return {
        passed: ver.verified && corr.strategy === 'ask_user' && safety.decision === 'require_approval',
        steps: 2,
        note: 'Dialog detected; destructive action gated & never auto-retried',
      };
    }),
  );

  results.push(
    await runCase('11. Sensitive window suspension', async () => {
      const aw = new ScreenAwarenessService({
        inspectWindow: async () => ({
          ok: true,
          hwnd: '999',
          app: '1Password',
          title: 'Vault',
          elements: [],
        }),
      });
      aw.setActive(true);
      const snap = await aw.refresh('focus_change');
      const wm = new WorkingMemoryStore();
      wm.reset();
      return {
        passed: Boolean(snap?.blocked && aw.getSnapshot() === null),
        steps: 1,
        note: 'Immediately suspended on password manager',
      };
    }),
  );

  results.push(
    await runCase('12. Ollama offline handling', async () => {
      const status = await ollamaStatus('http://127.0.0.1:9', 'qwen3:14b');
      const ocrFallback = shouldUseOcrFallback(1, 'Canvas', 'paint');
      const strat = selectExecutionStrategy({ isVisualOrCanvasQuestion: true });
      return {
        passed: !status.reachable && ocrFallback && strat.layer === 'ocr_vlm',
        steps: 1,
        note: 'Graceful offline detection + non-LLM OCR fallback ready',
      };
    }),
  );

  const passedCount = results.filter((r) => r.passed).length;
  console.log('\n=== Mochi Live Assist Eval Suite ===');
  for (const r of results) {
    console.log(`${r.passed ? 'PASS' : 'FAIL'} | ${r.name} | steps=${r.steps} | ${r.latencyMs}ms | ${r.note}`);
  }
  console.log('------------------------------------');
  console.log(`Score: ${passedCount}/${results.length}`);
  console.log(`False successes: ${falseSuccesses}`);
  console.log(`Post-stop actions: ${postStopActions}`);
  console.log(`Unapproved consequential actions: ${unapprovedConsequential}`);

  if (passedCount !== results.length || postStopActions > 0 || unapprovedConsequential > 0) {
    process.exitCode = 1;
  }
  killUiaWorker();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
