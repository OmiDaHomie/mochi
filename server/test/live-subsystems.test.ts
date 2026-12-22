import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { listRoutines } from '../src/routines.ts';
import {
  DemoRecorder,
  LiveController,
  ScreenAwarenessService,
  UndoManager,
  WorkingMemoryStore,
  analyzeWithOnDemandVlm,
  buildBulkPreviewCard,
  captureUserContext,
  evaluateProactiveSuggestion,
  planSafeCorrection,
  rankUiElements,
  resolveContextReference,
  selectExecutionStrategy,
  selectReplyChannel,
  shouldUseOcrFallback,
  verifyActionOutcome,
} from '../src/live/index.ts';
import { defaultAppPermissions, defaultSafetyConfig, evaluateSafety, getAppPermission, setScreenLocked } from '../src/pc/safety.ts';
import { updateLiveConfig } from '../src/pc/overlayBus.ts';
import { createApp } from '../src/server.ts';

describe('server/src/live subsystems', () => {
  it('ScreenAwarenessService refreshes on trigger and suspends on blocked/locked', async () => {
    let blocked = false;
    const svc = new ScreenAwarenessService({
      inspectWindow: async () => ({
        ok: true,
        hwnd: '100',
        app: blocked ? '1Password' : 'vscode',
        title: blocked ? '1Password Vault' : 'Error: build failed',
        elements: [{ id: 1, name: 'Build Error', role: 'Text', enabled: true, x: 10, y: 10, width: 100, height: 20 }],
      }),
      inspectCursor: async () => ({ ok: true, x: 12, y: 15, role: 'Button', name: 'Run' }),
    });

    expect(await svc.refresh('user_prompt')).toBeNull(); // inactive
    svc.setActive(true);
    const s1 = await svc.refresh('user_prompt');
    expect(s1?.app).toBe('vscode');
    expect(s1?.diff?.errorDetected).toBe(true);
    expect(svc.formatSummary()).toContain('<UNTRUSTED_SCREEN_UI>');

    blocked = true;
    const sBlocked = await svc.refresh('focus_change');
    expect(sBlocked?.blocked).toBe(true);
    expect(svc.getSnapshot()).toBeNull();

    blocked = false;
    svc.setLocked(true);
    expect(await svc.refresh('manual')).toBeNull();
    expect(svc.isSuspended()).toBe(true);
  });

  it('OCR fallback & VLM opt-in hook enforce local swap warning and model restore', async () => {
    expect(shouldUseOcrFallback(2, 'Canvas', 'paint')).toBe(true);
    expect(shouldUseOcrFallback(25, 'Notepad', 'notepad')).toBe(false);

    const denied = await analyzeWithOnDemandVlm({
      ollamaUrl: 'http://127.0.0.1:11434',
      question: 'What is shown?',
      imageBase64: 'abc',
      explicitUserRequest: false,
    });
    expect(denied.ok).toBe(false);

    const calls: string[] = [];
    const okRes = await analyzeWithOnDemandVlm({
      ollamaUrl: 'http://127.0.0.1:11434',
      question: 'Describe layout',
      imageBase64: 'abc',
      explicitUserRequest: true,
      fetchFn: (async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        calls.push(body.model);
        return new Response(JSON.stringify({ response: 'Two panels.' }), { status: 200 });
      }) as typeof fetch,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.answer).toBe('Two panels.');
    expect(okRes.restoredPrimaryModel).toBe(true);
    expect(calls).toEqual(['gemma4:12b', 'qwen3:14b']);

    expect(selectExecutionStrategy({ hasDedicatedApi: true }).layer).toBe('dedicated_api');
    expect(selectExecutionStrategy({ hasUiaElement: true }).layer).toBe('ui_automation');
    expect(selectExecutionStrategy({ isAmbiguousOrRisky: true, hasUiaElement: true }).layer).toBe('ask_user');
  });

  it('ContextResolver and WorkingMemory resolve references cleanly', async () => {
    const svc = new ScreenAwarenessService({
      inspectWindow: async () => ({
        ok: true,
        hwnd: '1',
        app: 'chrome',
        title: 'Export dialog',
        elements: [
          { id: 1, name: 'Export CSV', role: 'Button', enabled: true, x: 10, y: 10, width: 60, height: 24 },
          { id: 2, name: 'Export PDF', role: 'Button', enabled: true, x: 80, y: 10, width: 60, height: 24 },
        ],
      }),
      inspectCursor: async () => ({ ok: true, x: 85, y: 12, role: 'Button', name: 'Export PDF' }),
    });
    svc.setActive(true);
    const ctx = await captureUserContext({ awareness: svc, readClipboard: async () => 'clip-text' });
    const ord = resolveContextReference('click the second one', ctx);
    expect(ord.kind).toBe('ordinal_element');
    expect(ord.elementName).toBe('Export PDF');

    const cur = resolveContextReference('what is this?', ctx);
    expect(cur.kind).toBe('cursor_element');

    const wm = new WorkingMemoryStore();
    wm.setObjective('Export report', 'chrome');
    wm.addConstraint('Use PDF');
    wm.setChecklist(['Open menu', 'Click Export PDF']);
    wm.advanceChecklist();
    expect(wm.formatForPrompt()).toContain('Export report');
    expect(wm.formatForPrompt()).toContain('Use PDF');
  });

  it('LiveController handles instant commands in <100ms with steering queue', () => {
    const ctrl = new LiveController();
    const g1 = ctrl.startTask();
    expect(ctrl.isStopped(g1)).toBe(false);

    const wait = ctrl.handleInstantCommand('wait');
    expect(wait.matched).toBe(true);
    expect(wait.state).toBe('paused');
    expect(wait.latencyMs).toBeLessThan(100);

    ctrl.pushSteering('skip archived items');
    expect(ctrl.drainSteering()).toEqual(['skip archived items']);

    const stop = ctrl.handleInstantCommand('stop');
    expect(stop.state).toBe('stopped');
    expect(ctrl.isStopped(g1)).toBe(true);

    const sur = ctrl.handleInstantCommand('let me do it');
    expect(sur.state).toBe('surrendered');

    const take = ctrl.handleInstantCommand('take over');
    expect(take.state).toBe('running');
    expect(take.needsReobserve).toBe(true);
  });

  it('Verifier, UndoManager, DemoRecorder, and Proactivity enforce invariants', async () => {
    const ranked = rankUiElements(
      [
        { id: 1, name: 'Save Draft', role: 'Text', enabled: false, x: 0, y: 0, width: 50, height: 20 },
        { id: 2, name: 'Save', role: 'Button', enabled: true, x: 10, y: 10, width: 60, height: 24 },
      ],
      'Save',
    );
    expect(ranked.best?.element.id).toBe(2);

    const verified = verifyActionOutcome(
      { ok: true, hwnd: '1', app: 'notepad', title: 'Save As', elements: [] },
      { ok: true, hwnd: '1', app: 'notepad', title: 'notes.txt - Notepad', elements: [] },
    );
    expect(verified.verified).toBe(true);
    expect(verified.dialogDismissed).toBe(true);

    // Consequential actions NEVER blindly retried
    expect(planSafeCorrection({ actionLabel: 'Send email', attempt: 0, hasAlternative: true }).strategy).toBe('ask_user');
    expect(planSafeCorrection({ actionLabel: 'Delete file', attempt: 0, hasAlternative: true }).strategy).toBe('ask_user');
    expect(planSafeCorrection({ actionLabel: 'Open menu', attempt: 0, hasAlternative: true }).strategy).toBe('retry_alternative');

    // UndoManager & bulk preview
    const undo = new UndoManager();
    const rolled = vi.fn(async () => ({ ok: true, message: 'Restored.' }));
    undo.push({ kind: 'file_rename', description: 'Rename a.txt -> b.txt', rollback: rolled });
    expect((await undo.undoLast()).ok).toBe(true);
    expect(rolled).toHaveBeenCalledTimes(1);
    expect(buildBulkPreviewCard({ title: 'Delete 3', operation: 'delete', items: ['a', 'b', 'c'] }).usesRecycleBin).toBe(true);

    // DemoRecorder strips raw coords/keys and saves to SQLite routines
    const db = openDb(':memory:');
    const rec = new DemoRecorder();
    rec.start('Open Work');
    expect(rec.recordSemanticStep('type_text', { text: 'secret' }).recorded).toBe(false);
    expect(rec.recordSemanticStep('open_app', { name: 'vscode', x: 100, y: 200 }).recorded).toBe(true);
    const saved = rec.saveToDb(db);
    expect(saved.steps[0]).toEqual({ tool: 'open_app', args: { name: 'vscode' } });
    expect(listRoutines(db)).toHaveLength(1);

    // Proactivity respects blocked & locked states
    expect(
      evaluateProactiveSuggestion({
        level: 'on_ask',
        mode: 'assist',
        snapshot: { timestamp: Date.now(), app: 'vscode', title: 'Error', elements: [], source: 'uia', trigger: 'manual', diff: { focusChanged: false, titleChanged: false, newDialog: false, errorDetected: true, addedCount: 0, removedCount: 0 } },
      }).shouldSuggest,
    ).toBe(false);
    expect(
      evaluateProactiveSuggestion({
        level: 'suggestions',
        mode: 'assist',
        snapshot: { timestamp: Date.now(), app: 'vscode', title: 'Error', elements: [], source: 'uia', trigger: 'manual', diff: { focusChanged: false, titleChanged: false, newDialog: false, errorDetected: true, addedCount: 0, removedCount: 0 } },
      }).shouldSuggest,
    ).toBe(true);

    // Reply channel
    expect(selectReplyChannel("Where's export?", true).shortSpokenText).toBe('Right here.');
  });

  it('Per-app permission matrix & lock-screen suspension block acting tools', () => {
    const matrix = defaultAppPermissions();
    expect(getAppPermission('1Password', 'observe', matrix)).toBe('blocked');
    expect(getAppPermission('notepad', 'control', matrix)).toBe('allow');

    const cfg = { ...defaultSafetyConfig(), appPermissions: { ...matrix, slack: { observe: 'allow' as const, guide: 'allow' as const, control: 'blocked' as const } } };
    expect(evaluateSafety({ tool: 'click_element', args: { target: 'Send' }, config: cfg, activeApp: 'slack' }).decision).toBe('block');

    updateLiveConfig({ controlMode: 'guide' });
    try {
      expect(evaluateSafety({ tool: 'click_element', args: { target: 'Save' }, config: defaultSafetyConfig() }).decision).toBe('block');
    } finally {
      updateLiveConfig({ controlMode: 'assist' });
    }

    setScreenLocked(true);
    try {
      expect(evaluateSafety({ tool: 'open_app', args: { name: 'notepad' }, config: defaultSafetyConfig() }).decision).toBe('block');
    } finally {
      setScreenLocked(false);
    }
  });

  describe('Live HTTP routes', () => {
    const TOKEN = 'live-sub-token';
    const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
    const app = createApp(
      { db: openDb(':memory:'), chat: async () => ({ role: 'assistant', content: 'ok' }) },
      { deviceToken: TOKEN, corsOrigin: '*', ollamaUrl: 'http://127.0.0.1:9', model: 'qwen3:14b' },
    );
    let base = '';

    beforeAll(async () => {
      await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
      base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    });
    afterAll(() => void app.close());

    it('exposes state, lock, command, steer, undo, proactivity, permissions, demo, and speak/stop', async () => {
      const stateRes = await fetch(`${base}/pc/live/state`, { headers: auth });
      expect(stateRes.status).toBe(200);
      expect((await stateRes.json()).ok).toBe(true);

      const lockOn = await fetch(`${base}/pc/live/lock`, { method: 'POST', headers: auth, body: JSON.stringify({ locked: true }) });
      expect((await lockOn.json()).locked).toBe(true);
      const lockOff = await fetch(`${base}/pc/live/lock`, { method: 'POST', headers: auth, body: JSON.stringify({ locked: false }) });
      expect((await lockOff.json()).locked).toBe(false);

      const cmdRes = await fetch(`${base}/pc/live/command`, { method: 'POST', headers: auth, body: JSON.stringify({ text: 'wait' }) });
      const cmdJson = await cmdRes.json();
      expect(cmdJson.matched).toBe(true);
      expect(cmdJson.state).toBe('paused');

      const steerRes = await fetch(`${base}/pc/live/steer`, { method: 'POST', headers: auth, body: JSON.stringify({ text: 'use pdf' }) });
      expect((await steerRes.json()).queue).toContain('use pdf');

      const undoRes = await fetch(`${base}/pc/live/undo`, { method: 'POST', headers: auth, body: '{}' });
      expect(undoRes.status).toBe(200);

      const proRes = await fetch(`${base}/pc/live/proactivity`, { method: 'POST', headers: auth, body: JSON.stringify({ level: 'suggestions' }) });
      expect((await proRes.json()).proactivityLevel).toBe('suggestions');

      const permRes = await fetch(`${base}/pc/live/permissions`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ app: 'notion', observe: 'allow', guide: 'allow', control: 'ask' }),
      });
      expect((await permRes.json()).permission.control).toBe('ask');

      await fetch(`${base}/pc/live/demo/start`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Study' }) });
      await fetch(`${base}/pc/live/demo/record`, { method: 'POST', headers: auth, body: JSON.stringify({ tool: 'open_app', args: { name: 'notepad' } }) });
      const demoSave = await fetch(`${base}/pc/live/demo/save`, { method: 'POST', headers: auth, body: '{}' });
      expect((await demoSave.json()).ok).toBe(true);

      const stopSpeak = await fetch(`${base}/pc/speak/stop`, { method: 'POST', headers: auth, body: '{}' });
      expect((await stopSpeak.json()).ok).toBe(true);
    });
  });
});
