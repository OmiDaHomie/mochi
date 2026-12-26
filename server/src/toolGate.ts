import { join } from 'node:path';
import { getLiveConfig } from './pc/overlayBus.ts';
import {
  appendAuditLog,
  evaluateSafety,
  isKillSwitchActive,
  isScreenLocked,
  type AuditLogEntry,
  type PcToolName,
} from './pc/safety.ts';
import type { Tool, ToolContext } from './tools.ts';

export interface GateOptions {
  /** App in the foreground, for the per-app permission matrix. */
  activeApp?: string;
  /** Args to judge when they differ from the raw call (an element id resolved to its label, say). */
  safetyArgs?: Record<string, unknown>;
}

function blockReason(tool: Tool, args: Record<string, unknown>, ctx: ToolContext, opts: GateOptions) {
  if (tool.name.startsWith('pc_')) {
    const verdict = evaluateSafety({
      tool: tool.name.slice(3) as PcToolName,
      args: opts.safetyArgs ?? args,
      config: ctx.safetyConfig,
      approved: ctx.approved,
      activeApp: opts.activeApp,
    });
    if (verdict.decision === 'block') return { status: 'blocked' as const, reason: verdict.reason };
    if (verdict.decision === 'require_approval') return { status: 'require_approval' as const, reason: verdict.reason };
    return null;
  }
  if (tool.name === 'browser_click' || tool.name === 'browser_fill') {
    if (isScreenLocked()) return { status: 'blocked' as const, reason: 'Screen is locked — Mochi Live is suspended.' };
    const mode = getLiveConfig().controlMode;
    if (mode === 'observe' || mode === 'guide') {
      return { status: 'blocked' as const, reason: `${mode === 'observe' ? 'Observe' : 'Guide'} mode is active — Mochi won't click or type.` };
    }
  }
  return null;
}

/**
 * The only way model-requested tools should run. Every pc_* and browser_* call passes the kill switch and the
 * safety rules here, and leaves an audit entry, whether it runs, is refused or fails.
 */
export async function runGatedTool(
  tool: Tool,
  args: Record<string, unknown>,
  ctx: ToolContext,
  opts: GateOptions = {},
): Promise<unknown> {
  const controlsPc = tool.name.startsWith('pc_') || tool.name.startsWith('browser_');
  if (!controlsPc) return tool.run(args, ctx);

  const started = performance.now();
  const audit = (approval: AuditLogEntry['approval'], result: string) =>
    appendAuditLog(
      {
        timestamp: new Date().toISOString(),
        source: 'llm',
        path: 'llm',
        tool: tool.name.replace(/^pc_/, ''),
        args,
        approval,
        durationMs: Math.max(1, Math.round(performance.now() - started)),
        result,
      },
      ctx.auditLogPath ?? join(process.cwd(), 'logs', 'actions.log'),
    );

  // Closing Mochi's own browser only ever stops things, so it stays available.
  if (isKillSwitchActive() && tool.name !== 'browser_close') {
    const message = 'Kill switch is active — action cancelled.';
    audit('killed', message);
    return { ok: false, status: 'killed', message };
  }
  const refusal = blockReason(tool, args, ctx, opts);
  if (refusal) {
    audit(refusal.status === 'blocked' ? 'blocked' : 'pending', refusal.reason);
    return { ok: false, status: refusal.status, message: refusal.reason };
  }

  if (tool.selfAudited) return tool.run(args, ctx);
  const approval = ctx.approved ? 'approved' : 'auto';
  try {
    const result = await tool.run(args, ctx);
    const failed = result && typeof result === 'object' && (result as { ok?: unknown }).ok === false;
    audit(approval, failed ? `ERROR: ${String((result as { error?: unknown }).error ?? 'failed')}` : 'Done.');
    return result;
  } catch (e) {
    audit(approval, `ERROR: ${(e as Error).message}`);
    throw e;
  }
}
