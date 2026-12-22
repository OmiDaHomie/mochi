export type InteractionMode = 'observe' | 'guide' | 'assist' | 'act';

export type ProactivityLevel = 'off' | 'on_ask' | 'suggestions' | 'active';

export type AppPermissionDecision = 'allow' | 'ask' | 'blocked';

export interface AppPermissionEntry {
  observe: AppPermissionDecision;
  guide: AppPermissionDecision;
  control: AppPermissionDecision;
}

export type AppPermissionMatrix = Record<string, AppPermissionEntry>;

export type ExecutionLayer =
  | 'dedicated_api'
  | 'ui_automation'
  | 'keyboard_shortcut'
  | 'ocr_vlm'
  | 'physical_input'
  | 'ask_user';

export interface StepChecklistItem {
  id: string;
  label: string;
  status: 'pending' | 'active' | 'done' | 'failed' | 'skipped';
}

export interface ScreenDiff {
  focusChanged: boolean;
  titleChanged: boolean;
  newDialog: boolean;
  errorDetected: boolean;
  errorSummary?: string;
  addedCount: number;
  removedCount: number;
}

export interface CursorElementInfo {
  x: number;
  y: number;
  role?: string;
  name?: string;
  value?: string;
  isPassword?: boolean;
}

export interface ScreenSnapshot {
  timestamp: number;
  hwnd?: string;
  app: string;
  title: string;
  elevated?: boolean;
  selectedText?: string;
  cursor?: CursorElementInfo;
  elements: Array<{
    id: number;
    name: string;
    role: string;
    controlType?: string;
    value?: string;
    enabled: boolean;
    selected?: boolean;
    parent?: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
  diff?: ScreenDiff;
  blocked?: boolean;
  source: 'uia' | 'ocr' | 'mock';
  trigger: RefreshTrigger;
}

export type RefreshTrigger =
  | 'focus_change'
  | 'title_change'
  | 'user_prompt'
  | 'before_action'
  | 'after_action'
  | 'dialog_detected'
  | 'manual';

export interface WorkingMemory {
  objective: string;
  activeApp: string;
  constraints: string[];
  currentStep: string;
  completedSteps: string[];
  failedAttempts: Array<{ step: string; reason: string; at: number }>;
  referencedObjects: string[];
  pendingApprovals: string[];
  checklist: StepChecklistItem[];
  updatedAt: number;
}

export type GhostCursorState = 'idle' | 'glide' | 'click' | 'typing' | 'select' | 'uncertain' | 'hidden';
