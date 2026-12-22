import type { Db } from '../db.ts';
import { saveRoutine, type RoutineStep, type SavedRoutine } from '../routines.ts';
import type { PcToolName } from '../pc/safety.ts';

const ALLOWED_SEMANTIC_TOOLS = new Set<PcToolName>([
  'open_app',
  'focus_app',
  'close_app',
  'open_url',
  'web_search',
  'click_element',
  'media_control',
  'system_info',
  'clock',
]);

/**
 * Explicit "watch how I do this" semantic demo recorder.
 * Records ONLY semantic UIA/app steps — never raw x/y coordinates or raw keystrokes.
 * Saves directly into the existing SQLite `routines` table for 0-LLM replay.
 */
export class DemoRecorder {
  private recording = false;
  private draftName = '';
  private steps: RoutineStep[] = [];

  isRecording(): boolean {
    return this.recording;
  }

  start(name = ''): { ok: boolean; recording: boolean; name: string } {
    this.recording = true;
    this.draftName = name.trim();
    this.steps = [];
    return { ok: true, recording: true, name: this.draftName };
  }

  stop(): { ok: boolean; recording: boolean; steps: RoutineStep[]; name: string } {
    this.recording = false;
    return {
      ok: true,
      recording: false,
      name: this.draftName,
      steps: this.getSteps(),
    };
  }

  recordSemanticStep(tool: PcToolName, rawArgs: Record<string, unknown>): { recorded: boolean; reason?: string } {
    if (!this.recording) return { recorded: false, reason: 'Recorder is not active.' };
    if (!ALLOWED_SEMANTIC_TOOLS.has(tool)) {
      return { recorded: false, reason: `Skipped non-semantic tool "${tool}" (no raw coords or keystrokes).` };
    }
    const cleanArgs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawArgs)) {
      // Strip raw coordinates or sensitive typed text
      if (['x', 'y', 'width', 'height', 'text', 'keys', 'value', 'content'].includes(k.toLowerCase())) continue;
      cleanArgs[k] = v;
    }
    this.steps.push({ tool, args: cleanArgs });
    return { recorded: true };
  }

  getSteps(): RoutineStep[] {
    return this.steps.map((s) => ({ tool: s.tool, args: { ...s.args } }));
  }

  replaceSteps(steps: RoutineStep[]): RoutineStep[] {
    this.steps = steps
      .filter((s) => ALLOWED_SEMANTIC_TOOLS.has(s.tool))
      .map((s) => {
        const cleanArgs: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(s.args ?? {})) {
          if (['x', 'y', 'width', 'height', 'text', 'keys', 'value', 'content'].includes(k.toLowerCase())) continue;
          cleanArgs[k] = v;
        }
        return { tool: s.tool, args: cleanArgs };
      });
    return this.getSteps();
  }

  saveToDb(db: Db, name?: string): SavedRoutine {
    const finalName = (name ?? this.draftName).trim();
    if (!finalName) throw new Error('Routine name is required.');
    if (this.steps.length === 0) throw new Error('No semantic steps recorded yet.');
    const saved = saveRoutine(db, finalName, this.getSteps());
    this.recording = false;
    this.steps = [];
    this.draftName = '';
    return saved;
  }

  cancel(): void {
    this.recording = false;
    this.steps = [];
    this.draftName = '';
  }
}
