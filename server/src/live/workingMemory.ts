import type { StepChecklistItem, WorkingMemory } from './types.ts';

function emptyMemory(): WorkingMemory {
  return {
    objective: '',
    activeApp: '',
    constraints: [],
    currentStep: '',
    completedSteps: [],
    failedAttempts: [],
    referencedObjects: [],
    pendingApprovals: [],
    checklist: [],
    updatedAt: Date.now(),
  };
}

/**
 * Structured short-term session state for Live Assist.
 * Intentionally separate from permanent `mochi-memory.json`.
 */
export class WorkingMemoryStore {
  private state: WorkingMemory = emptyMemory();

  get(): WorkingMemory {
    return {
      ...this.state,
      constraints: [...this.state.constraints],
      completedSteps: [...this.state.completedSteps],
      failedAttempts: [...this.state.failedAttempts],
      referencedObjects: [...this.state.referencedObjects],
      pendingApprovals: [...this.state.pendingApprovals],
      checklist: this.state.checklist.map((c) => ({ ...c })),
    };
  }

  reset(): WorkingMemory {
    this.state = emptyMemory();
    return this.get();
  }

  setObjective(objective: string, activeApp?: string): void {
    this.state.objective = objective.trim().slice(0, 240);
    if (activeApp !== undefined) this.state.activeApp = activeApp.trim().slice(0, 80);
    this.state.updatedAt = Date.now();
  }

  setActiveApp(app: string): void {
    this.state.activeApp = app.trim().slice(0, 80);
    this.state.updatedAt = Date.now();
  }

  addConstraint(constraint: string): void {
    const clean = constraint.trim().slice(0, 160);
    if (!clean) return;
    if (!this.state.constraints.includes(clean)) {
      this.state.constraints.push(clean);
      if (this.state.constraints.length > 8) this.state.constraints.shift();
    }
    this.state.updatedAt = Date.now();
  }

  setCurrentStep(step: string): void {
    this.state.currentStep = step.trim().slice(0, 160);
    this.state.updatedAt = Date.now();
  }

  completeStep(step: string): void {
    const clean = step.trim().slice(0, 160);
    if (!clean) return;
    this.state.completedSteps.push(clean);
    if (this.state.completedSteps.length > 15) this.state.completedSteps.shift();
    if (this.state.currentStep === clean) this.state.currentStep = '';
    const item = this.state.checklist.find((c) => c.label === clean && c.status !== 'done');
    if (item) item.status = 'done';
    this.state.updatedAt = Date.now();
  }

  recordFailure(step: string, reason: string): void {
    this.state.failedAttempts.push({
      step: step.trim().slice(0, 120),
      reason: reason.trim().slice(0, 160),
      at: Date.now(),
    });
    if (this.state.failedAttempts.length > 10) this.state.failedAttempts.shift();
    const item = this.state.checklist.find((c) => c.label === step && c.status !== 'done');
    if (item) item.status = 'failed';
    this.state.updatedAt = Date.now();
  }

  addReference(ref: string): void {
    const clean = ref.trim().slice(0, 120);
    if (!clean) return;
    this.state.referencedObjects = [clean, ...this.state.referencedObjects.filter((r) => r !== clean)].slice(0, 8);
    this.state.updatedAt = Date.now();
  }

  setPendingApprovals(ids: string[]): void {
    this.state.pendingApprovals = [...ids];
    this.state.updatedAt = Date.now();
  }

  setChecklist(labels: string[]): StepChecklistItem[] {
    this.state.checklist = labels.map((label, i) => ({
      id: `step-${i + 1}`,
      label: label.trim().slice(0, 120),
      status: i === 0 ? 'active' : 'pending',
    }));
    this.state.updatedAt = Date.now();
    return this.state.checklist.map((c) => ({ ...c }));
  }

  advanceChecklist(): StepChecklistItem | null {
    const active = this.state.checklist.find((c) => c.status === 'active');
    if (active) active.status = 'done';
    const next = this.state.checklist.find((c) => c.status === 'pending') ?? null;
    if (next) {
      next.status = 'active';
      this.state.currentStep = next.label;
    } else {
      this.state.currentStep = '';
    }
    this.state.updatedAt = Date.now();
    return next ? { ...next } : null;
  }

  forgetLast(): boolean {
    if (this.state.constraints.length > 0) {
      this.state.constraints.pop();
      this.state.updatedAt = Date.now();
      return true;
    }
    if (this.state.referencedObjects.length > 0) {
      this.state.referencedObjects.shift();
      this.state.updatedAt = Date.now();
      return true;
    }
    return false;
  }

  /** Compact prompt block for injection into LLM turns. */
  formatForPrompt(): string {
    const s = this.state;
    const parts: string[] = [];
    if (s.objective) parts.push(`Objective: ${s.objective}`);
    if (s.activeApp) parts.push(`Active app: ${s.activeApp}`);
    if (s.constraints.length > 0) parts.push(`Constraints: ${s.constraints.join('; ')}`);
    if (s.currentStep) parts.push(`Current step: ${s.currentStep}`);
    if (s.completedSteps.length > 0) parts.push(`Done: ${s.completedSteps.slice(-5).join(' -> ')}`);
    if (s.failedAttempts.length > 0) {
      const last = s.failedAttempts[s.failedAttempts.length - 1];
      parts.push(`Last failure: ${last.step} (${last.reason})`);
    }
    if (s.referencedObjects.length > 0) parts.push(`Refs: ${s.referencedObjects.slice(0, 4).join(', ')}`);
    if (s.pendingApprovals.length > 0) parts.push(`Pending approvals: ${s.pendingApprovals.length}`);
    if (parts.length === 0) return '';
    return `Session working memory:\n${parts.map((p) => `- ${p}`).join('\n')}`;
  }
}
