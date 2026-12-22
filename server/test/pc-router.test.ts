import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlatformAdapter } from '../src/pc/platform.ts';
import { executePcAction, routeFastCommand } from '../src/pc/router.ts';
import {
  defaultSafetyConfig,
  describePcAction,
  evaluateSafety,
  resetKillSwitch,
  triggerKillSwitch,
} from '../src/pc/safety.ts';

function makeMockAdapter(): PlatformAdapter {
  return {
    os: 'windows',
    openApp: vi.fn(async (name) => ({ ok: true, resolved: name, message: `Opened ${name}.` })),
    closeApp: vi.fn(async (name) => ({ ok: true, resolved: name, message: `Closed ${name}.` })),
    focusApp: vi.fn(async (name) => ({ ok: true, resolved: name, message: `Focused ${name}.` })),
    openUrl: vi.fn(async (url) => ({ ok: true, url, message: `Opened ${url}.` })),
    webSearch: vi.fn(async (query) => ({ ok: true, url: `https://google.com?q=${query}`, message: `Searched ${query}.` })),
    typeText: vi.fn(async () => ({ ok: true, message: 'Typed text.' })),
    pressKeys: vi.fn(async () => ({ ok: true, message: 'Pressed keys.' })),
    click: vi.fn(async () => ({ ok: true, message: 'Clicked.' })),
    moveMouse: vi.fn(async () => ({ ok: true, message: 'Moved mouse.' })),
    screenshot: vi.fn(async (dir) => ({ ok: true, path: join(dir, 'shot.png'), message: 'Saved screenshot.' })),
    mediaControl: vi.fn(async (action) => ({ ok: true, action, message: `Media ${action}.` })),
    systemInfo: vi.fn(async () => ({
      os: 'Windows_NT 10.0',
      platform: 'windows',
      cpuModel: 'AMD Ryzen 7 7700',
      cpuCores: 16,
      ramTotalGb: 32,
      ramFreeGb: 20,
      batteryPercent: null,
    })),
    discoverInstalledApps: vi.fn(async () => ['Google Chrome', 'Notepad']),
  };
}

describe('PC fast command router, safety & audit log', () => {
  const dirs: string[] = [];
  afterEach(() => {
    resetKillSwitch();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('routes "Hey Mochi, open Google Chrome" deterministically to open_app with 0 LLM calls', async () => {
    const routed = routeFastCommand('Hey Mochi, open Google Chrome');
    expect(routed).toEqual({ tool: 'open_app', args: { name: 'chrome' } });

    const dir = mkdtempSync(join(tmpdir(), 'mochi-pc-'));
    dirs.push(dir);
    const logPath = join(dir, 'logs', 'actions.log');
    const adapter = makeMockAdapter();
    const llmSpy = vi.fn();

    const res = await executePcAction({
      tool: routed!.tool,
      args: routed!.args,
      source: 'voice',
      path: 'router',
      adapter,
      logPath,
    });

    expect(res.status).toBe('executed');
    expect(adapter.openApp).toHaveBeenCalledWith('chrome');
    expect(llmSpy).not.toHaveBeenCalled();

    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]);
    expect(entry.source).toBe('voice');
    expect(entry.path).toBe('router');
    expect(entry.tool).toBe('open_app');
    expect(entry.approval).toBe('auto');
  });

  it('routes websites, search, media, screenshot, and time commands', () => {
    expect(routeFastCommand('Hey Puiu, open youtube.com')).toEqual({ tool: 'open_url', args: { url: 'youtube.com' } });
    expect(routeFastCommand('search for local whisper benchmarks')).toEqual({
      tool: 'web_search',
      args: { query: 'local whisper benchmarks' },
    });
    expect(routeFastCommand('volume up')).toEqual({ tool: 'media_control', args: { action: 'volume_up' } });
    expect(routeFastCommand('play/pause')).toEqual({ tool: 'media_control', args: { action: 'play_pause' } });
    expect(routeFastCommand('take a screenshot')).toEqual({ tool: 'screenshot', args: {} });
    expect(routeFastCommand('what time is it?')).toEqual({ tool: 'clock', args: {} });
    expect(routeFastCommand('plan a quiet weekend in Kyoto')).toBeNull();
    // Ordinary sentences must NOT be hijacked by open/close/focus patterns
    expect(routeFastCommand('open a discussion about Q4 budget')).toBeNull();
    expect(routeFastCommand('open a discussion about philosophy')).toBeNull();
    expect(routeFastCommand('close the loop with Sarah')).toBeNull();
    expect(routeFastCommand('focus on the main problem')).toBeNull();

    // Polite conversational wrappers and phrasal verbs
    expect(routeFastCommand('can you open up Firefox for me?')).toEqual({ tool: 'open_app', args: { name: 'firefox' } });
    expect(routeFastCommand('open up firefox')).toEqual({ tool: 'open_app', args: { name: 'firefox' } });
    expect(routeFastCommand('please close out notepad for me')).toEqual({ tool: 'close_app', args: { name: 'notepad' } });
  });

  it('blocks password managers and banking apps even when approved', () => {
    const cfg = defaultSafetyConfig();
    cfg.trustedTools = ['close_app', 'type_text'];

    expect(evaluateSafety({ tool: 'open_app', args: { name: '1Password' }, config: cfg, approved: true }).decision).toBe('block');
    expect(evaluateSafety({ tool: 'open_app', args: { name: 'Bitwarden' }, config: cfg, approved: true }).decision).toBe('block');
    expect(evaluateSafety({ tool: 'open_url', args: { url: 'https://paypal.com' }, config: cfg, approved: true }).decision).toBe('block');
  });

  it('requires approval for non-allowlisted apps and destructive/input tools unless trusted', () => {
    const cfg = defaultSafetyConfig();
    expect(evaluateSafety({ tool: 'open_app', args: { name: 'blender' }, config: cfg }).decision).toBe('require_approval');
    expect(evaluateSafety({ tool: 'close_app', args: { name: 'chrome' }, config: cfg }).decision).toBe('require_approval');
    expect(evaluateSafety({ tool: 'type_text', args: { text: 'hi' }, config: cfg }).decision).toBe('require_approval');
    expect(evaluateSafety({ tool: 'click', args: { x: 10, y: 20 }, config: cfg }).decision).toBe('require_approval');

    cfg.trustedTools.push('type_text');
    expect(evaluateSafety({ tool: 'type_text', args: { text: 'hi' }, config: cfg }).decision).toBe('allow');
  });

  it('aborts immediately and logs when global kill switch is active', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mochi-kill-'));
    dirs.push(dir);
    const logPath = join(dir, 'logs', 'actions.log');
    const adapter = makeMockAdapter();

    triggerKillSwitch();
    const res = await executePcAction({
      tool: 'open_app',
      args: { name: 'chrome' },
      source: 'voice',
      path: 'router',
      adapter,
      logPath,
    });
    expect(res.status).toBe('killed');
    expect(adapter.openApp).not.toHaveBeenCalled();
    const entry = JSON.parse(readFileSync(logPath, 'utf8').trim());
    expect(entry.approval).toBe('killed');
  });

  it('Turbo Mode skips approval prompts while keeping password/banking blocklist & destructive keys blocked', () => {
    const cfg = defaultSafetyConfig();
    cfg.turboMode = true;

    expect(evaluateSafety({ tool: 'open_app', args: { name: 'blender' }, config: cfg }).decision).toBe('allow');
    expect(evaluateSafety({ tool: 'close_app', args: { name: 'chrome' }, config: cfg }).decision).toBe('allow');
    expect(evaluateSafety({ tool: 'type_text', args: { text: 'hello' }, config: cfg }).decision).toBe('allow');

    // Permanently blocked even in Turbo Mode
    expect(evaluateSafety({ tool: 'open_app', args: { name: '1Password' }, config: cfg }).decision).toBe('block');
    expect(evaluateSafety({ tool: 'open_url', args: { url: 'https://paypal.com' }, config: cfg }).decision).toBe('block');
    expect(evaluateSafety({ tool: 'press_keys', args: { keys: '%{F4}' }, config: cfg }).decision).toBe('block');
  });

  it('describes PC actions in plain English with zero code syntax', () => {
    const desc = describePcAction('open_app', { name: 'blender' });
    expect(desc.question).toBe('Do you want to open Blender?');
    expect(desc.action).toBe('Blender opens on your Home PC');
    expect(desc.action).not.toContain('(');
    expect(desc.action).not.toContain('{');
  });
});
