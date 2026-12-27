import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import {
  LiveController,
  ScreenAwarenessService,
  WorkingMemoryStore,
  planSafeCorrection,
  rankUiElements,
  selectReplyChannel,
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

  it('WorkingMemory keeps the goal, limits and steps for the prompt', () => {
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

  it('ranks controls, checks outcomes and never blindly retries something consequential', () => {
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

    it('exposes state, lock, command, steer, permissions and speak/stop', async () => {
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

      const permRes = await fetch(`${base}/pc/live/permissions`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ app: 'notion', observe: 'allow', guide: 'allow', control: 'ask' }),
      });
      expect((await permRes.json()).permission.control).toBe('ask');

      const stopSpeak = await fetch(`${base}/pc/speak/stop`, { method: 'POST', headers: auth, body: '{}' });
      expect((await stopSpeak.json()).ok).toBe(true);
    });
  });
});
