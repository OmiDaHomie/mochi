import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { deleteRoutine, listRoutines, matchRoutineTrigger, runSavedRoutine, saveRoutine } from '../src/routines.ts';
import { emitOverlay, overlaySubscriberCount, subscribeOverlay, updateLiveConfig } from '../src/pc/overlayBus.ts';
import { routeFastCommand } from '../src/pc/router.ts';
import { appendAuditLog, defaultSafetyConfig, describePcAction, evaluateSafety } from '../src/pc/safety.ts';
import { clickUiElement, findBestUiElement, type InspectWindowResult, type UiElement } from '../src/pc/uiAutomation.ts';
import { classifyVoiceIntent, createApp } from '../src/server.ts';
import { num } from '../src/tools.ts';

describe('UI Automation & safety', () => {
  const sample: UiElement[] = [
    { id: 1, role: 'Button', name: 'Save As', controlType: 'Button', enabled: true, x: 120, y: 80, width: 70, height: 28 },
    { id: 2, role: 'Button', name: 'Save', controlType: 'Button', enabled: true, x: 60, y: 80, width: 50, height: 28 },
    { id: 3, role: 'Edit', name: 'Address Bar', controlType: 'Edit', enabled: true, x: 300, y: 40, width: 400, height: 30 },
  ];
  const baseSnap: InspectWindowResult = {
    ok: true,
    hwnd: '1001',
    app: 'notepad',
    title: 'Untitled - Notepad',
    elevated: false,
    elements: sample,
  };

  it('findBestUiElement supports numeric ID, exact match, and substring match', () => {
    expect(findBestUiElement(sample, 2)?.name).toBe('Save');
    expect(findBestUiElement(sample, '3')?.name).toBe('Address Bar');
    expect(findBestUiElement(sample, 'save')?.name).toBe('Save');
    expect(findBestUiElement(sample, 'address')?.name).toBe('Address Bar');
    expect(findBestUiElement(sample, 'nonexistent')).toBeNull();
  });

  it('clickUiElement refuses blocked, stale, and elevated windows', async () => {
    const click = vi.fn(async () => ({ ok: true, message: 'clicked' }));
    const blocked1 = await clickUiElement('Unlock', {
      snapshot: null,
      inspectFn: async () => ({ ok: true, app: '1Password', title: '1Password Vault', elements: sample }),
      adapter: { click } as never,
    });
    expect(blocked1.ok).toBe(false);
    expect(blocked1.blocked).toBe(true);
    expect(click).not.toHaveBeenCalled();

    const blocked2 = await clickUiElement('Save', {
      snapshot: null,
      inspectFn: async () => ({ ok: true, app: 'chrome', title: 'Chase Online Banking', elements: sample }),
      adapter: { click } as never,
    });
    expect(blocked2.ok).toBe(false);
    expect(blocked2.blocked).toBe(true);

    // Stale hwnd changed
    const staleHwnd = await clickUiElement(2, {
      snapshot: baseSnap,
      inspectFn: async () => ({ ...baseSnap, hwnd: '9999' }),
      adapter: { click } as never,
    });
    expect(staleHwnd.ok).toBe(false);
    expect(staleHwnd.stale).toBe(true);

    // Stale element moved >30px
    const movedSnap: InspectWindowResult = {
      ...baseSnap,
      elements: sample.map((e) => (e.id === 2 ? { ...e, x: e.x + 45 } : e)),
    };
    const staleMoved = await clickUiElement(2, {
      snapshot: baseSnap,
      inspectFn: async () => movedSnap,
      adapter: { click } as never,
    });
    expect(staleMoved.ok).toBe(false);
    expect(staleMoved.stale).toBe(true);

    // Elevated Administrator window rejected
    const elevatedRes = await clickUiElement(2, {
      snapshot: baseSnap,
      inspectFn: async () => ({ ...baseSnap, elevated: true }),
      adapter: { click } as never,
    });
    expect(elevatedRes.ok).toBe(false);
    expect(elevatedRes.elevated).toBe(true);
    expect(click).not.toHaveBeenCalled();

    // Valid numeric ID click
    const okRes = await clickUiElement(2, {
      snapshot: baseSnap,
      inspectFn: async () => baseSnap,
      adapter: { click } as never,
    });
    expect(okRes.ok).toBe(true);
    expect(click).toHaveBeenCalledWith(60, 80);
  });

  it('evaluateSafety enforces Turbo Mode hard-gate on terminal/delete/pay actions', () => {
    const cfg = defaultSafetyConfig();
    expect(evaluateSafety({ tool: 'click_element', args: { target: 'Save' }, config: cfg }).decision).toBe(
      'require_approval',
    );
    expect(
      evaluateSafety({ tool: 'click_element', args: { target: 'Save' }, config: { ...cfg, turboMode: true } }).decision,
    ).toBe('allow');

    // Even with turboMode + trustedTools, high-risk actions still require approval
    const turboCfg = { ...cfg, turboMode: true, trustedTools: ['type_text', 'press_keys', 'click_element'] as never };
    expect(
      evaluateSafety({ tool: 'type_text', args: { text: 'rm -rf' }, config: turboCfg, activeApp: 'WindowsTerminal' })
        .decision,
    ).toBe('require_approval');
    expect(
      evaluateSafety({ tool: 'press_keys', args: { keys: '{ENTER}' }, config: turboCfg, activeApp: 'powershell' })
        .decision,
    ).toBe('require_approval');
    expect(
      evaluateSafety({ tool: 'click_element', args: { target: 'Delete Account' }, config: turboCfg }).decision,
    ).toBe('require_approval');
    expect(
      evaluateSafety({ tool: 'click_element', args: { target: 'Pay Now' }, config: turboCfg }).decision,
    ).toBe('require_approval');
    expect(describePcAction('click_element', { target: 'Save' }).question).toContain('Save');
  });

  it('appendAuditLog redacts typed text, values, content, and keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mochi-log-'));
    try {
      const logPath = join(dir, 'actions.log');
      appendAuditLog(
        {
          timestamp: '2026-12-17T00:00:00Z',
          source: 'llm',
          path: 'llm',
          tool: 'type_text',
          args: { text: 'super secret note', target: 'Notepad', keys: '^v' },
          approval: 'approved',
          durationMs: 12,
          result: 'Typed',
        },
        logPath,
      );
      const line = JSON.parse(readFileSync(logPath, 'utf8').trim());
      expect(line.args.text).toBe('[redacted]');
      expect(line.args.keys).toBe('[redacted]');
      expect(line.args.target).toBe('Notepad');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('overlayBus & /pc/live endpoints', () => {
  it('publishes overlay events to subscribers and cleans up on close', () => {
    const emitter = new EventEmitter();
    const chunks: string[] = [];
    const fakeRes = Object.assign(emitter, {
      writableEnded: false,
      destroyed: false,
      writeHead: vi.fn(),
      write: vi.fn((chunk: string) => {
        chunks.push(chunk);
        return true;
      }),
    });

    const before = overlaySubscriberCount();
    subscribeOverlay(fakeRes as never);
    expect(overlaySubscriberCount()).toBe(before + 1);

    emitOverlay({ kind: 'ring', x: 100, y: 200, label: 'Send' });
    expect(chunks.some((c) => c.includes('"kind":"ring"') && c.includes('"label":"Send"'))).toBe(true);

    emitter.emit('close');
    expect(overlaySubscriberCount()).toBe(before);
  });

  describe('HTTP routes', () => {
    const TOKEN = 'live-test-token';
    const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
    const app = createApp(
      { db: openDb(':memory:'), chat: async () => ({ role: 'assistant', content: 'ok' }) },
      { deviceToken: TOKEN, corsOrigin: '*', ollamaUrl: 'http://127.0.0.1:9', model: 'qwen3:8b' },
    );
    let base = '';

    beforeAll(async () => {
      await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
      base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    });
    afterAll(() => void app.close());

    it('toggles live mode, clears overlay, and requires auth on overlay stream', async () => {
      expect((await fetch(`${base}/pc/overlay/stream`)).status).toBe(401);

      const toggle1 = await fetch(`${base}/pc/live/toggle`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ active: true }),
      });
      expect(toggle1.status).toBe(200);
      expect(await toggle1.json()).toEqual({ ok: true, active: true });

      const clearRes = await fetch(`${base}/pc/overlay/clear`, {
        method: 'POST',
        headers: auth,
        body: '{}',
      });
      expect(clearRes.status).toBe(200);
      expect(await clearRes.json()).toEqual({ ok: true });

      const cfgPost = await fetch(`${base}/pc/live/config`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          displayIndex: 1,
          displayBounds: { x: 1920, y: 0, width: 1920, height: 1080 },
          controlMode: 'observe',
        }),
      });
      expect(cfgPost.status).toBe(200);
      expect(await cfgPost.json()).toMatchObject({
        ok: true,
        displayIndex: 1,
        controlMode: 'observe',
        displayBounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      });
      const cfgGet = await (await fetch(`${base}/pc/live/config`, { headers: auth })).json();
      expect(cfgGet.displayIndex).toBe(1);
      expect(cfgGet.controlMode).toBe('observe');
      expect(typeof cfgGet.active).toBe('boolean');
      updateLiveConfig({ displayIndex: 0, controlMode: 'act' });

      const cancelRes = await fetch(`${base}/pc/cancel`, { method: 'POST', headers: auth, body: '{}' });
      expect(cancelRes.status).toBe(200);
      expect(await cancelRes.json()).toEqual({ ok: true, cancelled: true });
    });
  });

  it('classifyVoiceIntent filters side chatter and handles voice approvals', () => {
    expect(
      classifyVoiceIntent("No, I can't. No, no. Let me just fix the headphones.", {
        alwaysOn: true,
        inFollowUpWindow: true,
      }),
    ).toBe('ignore');
    expect(
      classifyVoiceIntent('can you open up Path of Exile 2 for me?', {
        alwaysOn: true,
        inFollowUpWindow: false,
      }),
    ).toBe('command');
    expect(
      classifyVoiceIntent('yes, go ahead', {
        alwaysOn: true,
        hasPendingApproval: true,
      }),
    ).toBe('approve');
    expect(
      classifyVoiceIntent('not now', {
        alwaysOn: true,
        hasPendingApproval: true,
      }),
    ).toBe('deny');
    expect(num('3', -1)).toBe(3);
    expect(num('450.5', 0)).toBe(450.5);
    expect(num('bad', -1)).toBe(-1);
  });

  it('routes stop/cancel/clear commands, enforces Observe mode, and detects ambiguous UI targets', async () => {
    expect(routeFastCommand('stop')).toEqual({ tool: 'stop', args: {} });
    expect(routeFastCommand('Hey Mochi, clear overlay')).toEqual({ tool: 'stop', args: {} });

    updateLiveConfig({ controlMode: 'observe' });
    try {
      const res = evaluateSafety({
        tool: 'click_element',
        args: { target: 'Save' },
        config: { ...defaultSafetyConfig(), turboMode: true },
      });
      expect(res.decision).toBe('block');
      expect(res.reason).toContain('Observe mode');
    } finally {
      updateLiveConfig({ controlMode: 'act' });
    }

    const click = vi.fn(async () => ({ ok: true, message: 'clicked' }));
    const multiSnap: InspectWindowResult = {
      ok: true,
      hwnd: '2002',
      app: 'explorer',
      title: 'Files',
      elevated: false,
      elements: [
        { id: 1, role: 'Button', name: 'Open File', enabled: true, x: 50, y: 50, width: 60, height: 24 },
        { id: 2, role: 'Button', name: 'Open Folder', enabled: true, x: 150, y: 50, width: 60, height: 24 },
      ],
    };
    const amb = await clickUiElement('Open', {
      snapshot: null,
      inspectFn: async () => multiSnap,
      adapter: { click } as never,
    });
    expect(amb.ok).toBe(false);
    expect(amb.ambiguous).toBe(true);
    expect(amb.matches).toEqual([
      { id: 1, name: 'Open File' },
      { id: 2, name: 'Open Folder' },
    ]);
    expect(click).not.toHaveBeenCalled();
  });

  it('saves, matches, replays with 0 LLM calls, and deletes routines', async () => {
    const db = openDb(':memory:');
    saveRoutine(db, 'Morning Setup', [{ tool: 'clock', args: {} }]);
    expect(listRoutines(db)).toHaveLength(1);

    const matched = matchRoutineTrigger(db, 'Hey Mochi, run my morning setup routine!');
    expect(matched?.name).toBe('morning setup');

    const res = await runSavedRoutine({ routine: matched!, source: 'voice', adapter: {} as never });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('executed');
    expect(res.message).toContain('Ran "morning setup"');

    const del = deleteRoutine(db, 'morning setup');
    expect(del.deleted).toBe(1);
    expect(listRoutines(db)).toHaveLength(0);
  });
});
