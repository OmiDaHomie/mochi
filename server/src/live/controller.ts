export type InstantCommand =
  | 'stop'
  | 'wait'
  | 'continue'
  | 'go_back'
  | 'not_that_one'
  | 'other_one'
  | 'surrender'
  | 'take_over'
  | 'forget_that';

export type ControllerState = 'idle' | 'running' | 'paused' | 'surrendered' | 'stopped';

export interface InstantCommandResult {
  matched: boolean;
  command?: InstantCommand;
  state: ControllerState;
  message: string;
  needsReobserve: boolean;
  generation: number;
  latencyMs: number;
}

const COMMAND_PATTERNS: Array<[InstantCommand, RegExp]> = [
  ['stop', /^(?:stop|halt|abort|freeze|kill|cancel(?:\s+everything|\s+now)?)$/i],
  ['wait', /^(?:wait|pause|hold on|hang on|one sec(?:ond)?)$/i],
  ['continue', /^(?:continue|resume|go ahead|keep going|carry on)$/i],
  ['go_back', /^(?:go back|undo(?:\s+that)?|back|step back|revert)$/i],
  ['not_that_one', /^(?:not that one|wrong one|no not that|different one)$/i],
  ['other_one', /^(?:the other one|other one|next one|try the other)$/i],
  ['surrender', /^(?:let me do it|i(?:'ll| will) do it|hands off|my turn|let me take over)$/i],
  ['take_over', /^(?:take over|you take over|your turn|drive from here|continue from here)$/i],
  ['forget_that', /^(?:forget that|never mind|scratch that|ignore that|drop that)$/i],
];

export function matchInstantCommand(rawInput: string): InstantCommand | null {
  const cleaned = rawInput
    .trim()
    .replace(/^(?:(?:hey|ok|okay)\s+)?(?:mochi|puiu)[\s,.:!-]+/i, '')
    .replace(/[.?!,]+$/, '')
    .trim();
  if (!cleaned) return null;
  for (const [cmd, re] of COMMAND_PATTERNS) {
    if (re.test(cleaned)) return cmd;
  }
  return null;
}

/**
 * Real-time interruption & steering controller.
 * Completely independent of the LLM (<1ms synchronous dispatch, well under 100ms target).
 */
export class LiveController {
  private state: ControllerState = 'idle';
  private generation = 0;
  private steeringQueue: string[] = [];
  private lastActionLabel = '';
  private alternativeIndex = 0;
  private onEvent?: (ev: { command: InstantCommand; state: ControllerState; message: string }) => void;

  constructor(opts?: { onEvent?: (ev: { command: InstantCommand; state: ControllerState; message: string }) => void }) {
    this.onEvent = opts?.onEvent;
  }

  getState(): ControllerState {
    return this.state;
  }

  getGeneration(): number {
    return this.generation;
  }

  isStopped(capturedGeneration?: number): boolean {
    if (this.state === 'stopped' || this.state === 'surrendered') return true;
    if (capturedGeneration !== undefined && capturedGeneration !== this.generation) return true;
    return false;
  }

  isPaused(): boolean {
    return this.state === 'paused';
  }

  startTask(): number {
    this.generation += 1;
    this.state = 'running';
    this.steeringQueue = [];
    this.alternativeIndex = 0;
    return this.generation;
  }

  completeTask(): void {
    if (this.state === 'running') this.state = 'idle';
  }

  setLastAction(label: string): void {
    this.lastActionLabel = label;
  }

  getLastAction(): string {
    return this.lastActionLabel;
  }

  getAlternativeIndex(): number {
    return this.alternativeIndex;
  }

  /** Mid-task steering queue: inject corrections between steps without restarting. */
  pushSteering(instruction: string): void {
    const clean = instruction.trim();
    if (!clean) return;
    this.steeringQueue.push(clean);
    if (this.steeringQueue.length > 10) this.steeringQueue.shift();
  }

  drainSteering(): string[] {
    return this.steeringQueue.splice(0, this.steeringQueue.length);
  }

  peekSteering(): string[] {
    return [...this.steeringQueue];
  }

  /** Execute an instant command synchronously (<1ms, zero LLM). */
  handleInstantCommand(rawInput: string): InstantCommandResult {
    const t0 = performance.now();
    const cmd = matchInstantCommand(rawInput);
    if (!cmd) {
      return {
        matched: false,
        state: this.state,
        message: '',
        needsReobserve: false,
        generation: this.generation,
        latencyMs: Number((performance.now() - t0).toFixed(3)),
      };
    }

    let message = '';
    let needsReobserve = false;

    switch (cmd) {
      case 'stop':
        this.generation += 1;
        this.state = 'stopped';
        this.steeringQueue = [];
        message = 'Stopped immediately.';
        break;
      case 'wait':
        this.state = 'paused';
        message = 'Paused. Say "continue" when ready.';
        break;
      case 'continue':
        this.state = 'running';
        needsReobserve = true;
        message = 'Re-checking screen and resuming.';
        break;
      case 'go_back':
        this.pushSteering('User requested undo/go back to previous state.');
        needsReobserve = true;
        message = 'Stepping back.';
        break;
      case 'not_that_one':
        this.alternativeIndex += 1;
        this.pushSteering('User rejected that target — pick a different match.');
        needsReobserve = true;
        message = 'Okay, not that one — checking alternatives.';
        break;
      case 'other_one':
        this.alternativeIndex += 1;
        this.pushSteering('User asked for the other option.');
        needsReobserve = true;
        message = 'Switching to the other option.';
        break;
      case 'surrender':
        this.generation += 1;
        this.state = 'surrendered';
        message = 'All yours. Say "take over" whenever you want me back.';
        break;
      case 'take_over':
        this.generation += 1;
        this.state = 'running';
        needsReobserve = true;
        message = 'Taking over from where you left off.';
        break;
      case 'forget_that':
        this.steeringQueue = [];
        message = 'Forgot that.';
        break;
    }

    this.onEvent?.({ command: cmd, state: this.state, message });
    return {
      matched: true,
      command: cmd,
      state: this.state,
      message,
      needsReobserve,
      generation: this.generation,
      latencyMs: Number((performance.now() - t0).toFixed(3)),
    };
  }
}
