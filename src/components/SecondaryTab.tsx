import React from 'react';
import {
  FileText,
  Lightbulb,
  CheckSquare,
  LayoutGrid,
  Check,
  Sparkles,
  FolderOpen,
  Cpu,
  ShieldCheck,
  Calendar,
  Loader2,
  Sun,
  Plus,
  Trash2,
  Upload,
  Target,
  Bell,
  Activity,
  RefreshCw,
} from 'lucide-react';
import type { ActivityEntry, ProactiveFeedItem, ReminderRepeat, ServerGoal, ServerReminder } from '../lib/agentClient';
import type { LocalTaskItem } from '../lib/localData';
import type { AppSettings, DockTab, HardwareStats } from '../types';
import { LiveCards, type NotebookEntry } from './LiveCards';
import { MuseAvatar, type MascotState } from './MuseAvatar';

export interface SecondaryTabProps {
  activeTab: DockTab;
  activityLoading: boolean;
  activityLog: ActivityEntry[];
  docInputRef: React.RefObject<HTMLInputElement>;
  docStatus: string | null;
  goals: ServerGoal[];
  handleAddGoal: (e: React.FormEvent) => Promise<void>;
  handleAddReminder: (e: React.FormEvent) => Promise<void>;
  handleDeleteGoal: (goalId: string) => void;
  handleDeleteReminder: (reminderId: string) => void;
  handleProactiveAction: (actionId: string, execute: boolean) => Promise<void>;
  handleRefreshActivity: () => void;
  handleRunBriefing: () => Promise<void>;
  handleSaveToNotebook: (entry: NotebookEntry) => void;
  handleSaveToTasks: (items: Array<{ text: string; done?: boolean }>, title: string) => void;
  handleScanCalendar: () => Promise<void>;
  handleSendMessage: (text: string) => Promise<void>;
  handleToggleGoalStep: (goalId: string, stepIndex: number, nextDone: boolean) => void;
  handleUploadDocFile: (e: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
  hardware: HardwareStats;
  mascotState: MascotState;
  newGoalSteps: string;
  newGoalTitle: string;
  newReminderMinutes: string;
  newReminderRepeat: ReminderRepeat;
  newReminderTitle: string;
  notebook: NotebookEntry[];
  proactiveBusy: string | null;
  proactiveError: string | null;
  proactiveFeed: ProactiveFeedItem[];
  proactiveLoading: boolean;
  reminders: ServerReminder[];
  setActiveTab: React.Dispatch<React.SetStateAction<DockTab>>;
  setNewGoalSteps: React.Dispatch<React.SetStateAction<string>>;
  setNewGoalTitle: React.Dispatch<React.SetStateAction<string>>;
  setNewReminderMinutes: React.Dispatch<React.SetStateAction<string>>;
  setNewReminderRepeat: React.Dispatch<React.SetStateAction<ReminderRepeat>>;
  setNewReminderTitle: React.Dispatch<React.SetStateAction<string>>;
  setShowGoalForm: React.Dispatch<React.SetStateAction<boolean>>;
  setShowReminderForm: React.Dispatch<React.SetStateAction<boolean>>;
  setShowSettings: React.Dispatch<React.SetStateAction<boolean>>;
  setTasks: React.Dispatch<React.SetStateAction<LocalTaskItem[]>>;
  settings: AppSettings;
  showGoalForm: boolean;
  showReminderForm: boolean;
  tasks: LocalTaskItem[];
}

/** The dock tabs that have no view of their own: Insights and Widgets. */
export const SecondaryTab: React.FC<SecondaryTabProps> = ({
  activeTab,
  activityLoading,
  activityLog,
  docInputRef,
  docStatus,
  goals,
  handleAddGoal,
  handleAddReminder,
  handleDeleteGoal,
  handleDeleteReminder,
  handleProactiveAction,
  handleRefreshActivity,
  handleRunBriefing,
  handleSaveToNotebook,
  handleSaveToTasks,
  handleScanCalendar,
  handleSendMessage,
  handleToggleGoalStep,
  handleUploadDocFile,
  hardware,
  mascotState,
  newGoalSteps,
  newGoalTitle,
  newReminderMinutes,
  newReminderRepeat,
  newReminderTitle,
  notebook,
  proactiveBusy,
  proactiveError,
  proactiveFeed,
  proactiveLoading,
  reminders,
  setActiveTab,
  setNewGoalSteps,
  setNewGoalTitle,
  setNewReminderMinutes,
  setNewReminderRepeat,
  setNewReminderTitle,
  setShowGoalForm,
  setShowReminderForm,
  setShowSettings,
  setTasks,
  settings,
  showGoalForm,
  showReminderForm,
  tasks,
}) => {
  const tabMeta: Record<Exclude<DockTab, 'chat' | 'settings'>, { title: string; subtitle: string; icon: React.ReactNode }> = {
    notebook: {
      title: 'Local Notebook',
      subtitle: 'Private notes synced from your chats',
      icon: <FileText className="h-4 w-4 text-[var(--ink-muted)]" />,
    },
    insights: {
      title: settings.useAgentServer ? 'Proactive Feed' : 'Local Insights',
      subtitle: settings.useAgentServer
        ? 'Briefings & calendar nudges from Home PC'
        : `Powered by ${settings.model} on ${hardware.gpuName}`,
      icon: <Lightbulb className="h-4 w-4 text-[var(--ink-muted)]" />,
    },
    tasks: {
      title: 'Trip Tasks',
      subtitle: 'Stored locally in your browser',
      icon: <CheckSquare className="h-4 w-4 text-[var(--ink-muted)]" />,
    },
    widgets: {
      title: 'Local Widgets',
      subtitle: 'Quick tools on your Home PC',
      icon: <LayoutGrid className="h-4 w-4 text-[var(--ink-muted)]" />,
    },
  };

  if (activeTab === 'chat' || activeTab === 'settings') return null;
  const meta = tabMeta[activeTab];

  return (
    <div className="flex flex-1 flex-col min-h-0 px-4 pt-4 pb-3 overflow-y-auto bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2.5">
          <MuseAvatar size={34} state={mascotState} />
          <div>
            <h1 className="font-display text-[17px] font-semibold text-[var(--ink-primary)] leading-tight">
              {meta.title}
            </h1>
            <p className="text-[12px] text-[var(--ink-muted)]">{meta.subtitle}</p>
          </div>
        </div>
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-surface)] shadow-[var(--shadow-clay-sm)] border border-[var(--border-soft)]">
          {meta.icon}
        </span>
      </div>

      {activeTab === 'notebook' && (
        <div className="space-y-3">
          <input
            ref={docInputRef}
            type="file"
            accept=".txt,.md,.csv,.json"
            onChange={(e) => void handleUploadDocFile(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => docInputRef.current?.click()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-4 py-2.5 text-[12.5px] font-medium text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] transition hover:opacity-95 active:scale-[0.98]"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Upload Doc (.txt/.md/.csv/.json)</span>
          </button>
          {docStatus && (
            <p className="text-center text-[11.5px] font-medium text-[var(--ok)]">{docStatus}</p>
          )}
          {notebook.map((entry) => (
            <div key={entry.id} className="mochi-clay rounded-[22px] p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                  {entry.title}
                </p>
                <span className="rounded-full bg-[var(--bg-surface-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-muted)] capitalize">
                  {entry.cardType}
                </span>
              </div>
              <p className="mt-1 text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
                {entry.summary}
              </p>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className="w-full rounded-2xl bg-[var(--bg-surface-soft)] py-2.5 text-[13px] font-medium text-[var(--ink-primary)] hover:opacity-90 transition"
          >
            Return to Chat Thread
          </button>
        </div>
      )}

      {activeTab === 'insights' && (
        <div className="space-y-3">
          {settings.useAgentServer ? (
            <>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={proactiveBusy !== null}
                  onClick={() => void handleRunBriefing()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] active:scale-[0.98] disabled:opacity-55 transition"
                >
                  {proactiveBusy === 'briefing' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sun className="h-3.5 w-3.5" />
                  )}
                  <span>Run Briefing</span>
                </button>
                <button
                  type="button"
                  disabled={proactiveBusy !== null}
                  onClick={() => void handleScanCalendar()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--ink-primary)] border border-[var(--border-soft)] shadow-[var(--shadow-clay-sm)] active:scale-[0.98] disabled:opacity-55 transition"
                >
                  {proactiveBusy === 'scan' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Calendar className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                  )}
                  <span>Scan Calendar</span>
                </button>
              </div>

              {proactiveError && (
                <div className="rounded-2xl bg-[var(--danger-soft)] border border-[var(--danger)]/25 px-3.5 py-2.5 text-[12px] font-medium text-[var(--danger)]">
                  {proactiveError}
                </div>
              )}

              {proactiveLoading && proactiveFeed.length === 0 ? (
                <div className="mochi-clay rounded-[22px] p-5 flex items-center justify-center gap-2 text-[13px] text-[var(--ink-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading proactive feed…</span>
                </div>
              ) : proactiveFeed.length === 0 ? (
                <div className="mochi-clay rounded-[22px] p-4 flex items-start gap-3">
                  <Sparkles className="h-4 w-4 text-[var(--accent)] mt-0.5 shrink-0" />
                  <div>
                    <p className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                      All caught up
                    </p>
                    <p className="mt-0.5 text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
                      No briefings or calendar nudges yet. Tap Run Briefing or Scan Calendar above to check your schedule.
                    </p>
                  </div>
                </div>
              ) : (
                proactiveFeed.map((item) => (
                  <div key={item.id} className="mochi-clay rounded-[22px] p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span
                          className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                            item.kind === 'nudge'
                              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'bg-[var(--bg-surface-soft)] text-[var(--ink-muted)]'
                          }`}
                        >
                          {item.kind === 'nudge' ? 'Conflict Nudge' : 'Morning Briefing'}
                        </span>
                        <p className="mt-1 text-[13.5px] font-semibold text-[var(--ink-primary)]">
                          {item.title}
                        </p>
                      </div>
                      {item.status !== 'active' && (
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium capitalize ${
                            item.status === 'executed'
                              ? 'bg-[var(--ok-soft)] text-[var(--ok)]'
                              : 'bg-[var(--bg-surface-soft)] text-[var(--ink-muted)]'
                          }`}
                        >
                          {item.status}
                        </span>
                      )}
                    </div>

                    {item.say && (
                      <p className="text-[12.5px] text-[var(--ink-muted)] leading-relaxed whitespace-pre-wrap">
                        {item.say}
                      </p>
                    )}

                    {item.cards.length > 0 && (
                      <LiveCards
                        cards={item.cards}
                        onSaveToTasks={handleSaveToTasks}
                        onSaveToNotebook={handleSaveToNotebook}
                      />
                    )}

                    {item.actionId && item.status === 'active' && (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={proactiveBusy !== null}
                          onClick={() => void handleProactiveAction(item.actionId!, true)}
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent-ink)] shadow-[var(--shadow-clay-sm)] active:scale-[0.98] disabled:opacity-55 transition"
                        >
                          {proactiveBusy === item.actionId ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Check className="h-3 w-3" strokeWidth={2.4} />
                          )}
                          <span>Approve &amp; Execute</span>
                        </button>
                        <button
                          type="button"
                          disabled={proactiveBusy !== null}
                          onClick={() => void handleProactiveAction(item.actionId!, false)}
                          className="inline-flex items-center rounded-full bg-[var(--bg-surface-soft)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] active:scale-[0.98] disabled:opacity-55 transition"
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </>
          ) : (
            <>
              <div className="mochi-clay rounded-[22px] p-4 flex items-start gap-3">
                <Sparkles className="h-4 w-4 text-[var(--accent)] mt-0.5 shrink-0" />
                <div>
                  <p className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                    Proactive Briefings &amp; Calendar Nudges
                  </p>
                  <p className="mt-0.5 text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
                    Enable{' '}
                    <span className="font-medium text-[var(--ink-primary)]">
                      Use Agent Server
                    </span>{' '}
                    in Settings to receive morning briefings, calendar conflict nudges, and
                    one-tap approvals from your Home PC.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowSettings(true)}
                    className="mt-2.5 inline-flex items-center rounded-full bg-[var(--accent-soft)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent)] hover:opacity-90 transition"
                  >
                    Open Settings
                  </button>
                </div>
              </div>
              <div className="mochi-clay rounded-[22px] p-4 flex items-start gap-3">
                <ShieldCheck className="h-4 w-4 text-[var(--ok)] mt-0.5 shrink-0" />
                <div>
                  <p className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                    Zero Cloud Telemetry
                  </p>
                  <p className="mt-0.5 text-[12.5px] text-[var(--ink-muted)]">
                    All prompts, photos, and chat history stay between this phone and your Home PC
                    over {hardware.connectionMode}.
                  </p>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'tasks' && (
        <div className="space-y-4">
          {/* Goals Section */}
          <section className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                <Target className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>Goals</span>
              </div>
              <button
                type="button"
                onClick={() => setShowGoalForm((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] transition hover:opacity-90"
              >
                <Plus className="h-3 w-3" />
                <span>Add Goal</span>
              </button>
            </div>

            {showGoalForm && (
              <form
                onSubmit={(e) => void handleAddGoal(e)}
                className="mochi-clay rounded-[20px] p-3.5 space-y-2"
              >
                <input
                  type="text"
                  value={newGoalTitle}
                  onChange={(e) => setNewGoalTitle(e.target.value)}
                  placeholder="Goal title (e.g. Plan Lisbon weekend)"
                  className="w-full rounded-xl bg-[var(--bg-surface-soft)] px-3 py-2 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]/75 focus:outline-none"
                />
                <input
                  type="text"
                  value={newGoalSteps}
                  onChange={(e) => setNewGoalSteps(e.target.value)}
                  placeholder="Steps separated by commas"
                  className="w-full rounded-xl bg-[var(--bg-surface-soft)] px-3 py-2 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]/75 focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowGoalForm(false)}
                    className="rounded-full bg-[var(--bg-surface-soft)] px-3 py-1 text-[11.5px] text-[var(--ink-muted)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-full bg-[var(--accent)] px-3.5 py-1 text-[11.5px] font-medium text-[var(--accent-ink)]"
                  >
                    Save Goal
                  </button>
                </div>
              </form>
            )}

            {goals.length === 0 ? (
              <div className="mochi-clay rounded-[20px] p-3.5 text-[12.5px] text-[var(--ink-muted)]">
                No active goals yet. Tap + Add Goal or ask Mochi to create one.
              </div>
            ) : (
              goals.map((goal) => {
                const doneCount = goal.steps.filter((s) => s.done).length;
                const pct =
                  goal.steps.length > 0 ? Math.round((doneCount / goal.steps.length) * 100) : 0;
                return (
                  <div key={goal.id} className="mochi-clay rounded-[20px] p-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                          {goal.title}
                        </p>
                        <p className="text-[11px] text-[var(--ink-muted)]">
                          {doneCount}/{goal.steps.length} steps ({pct}%)
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteGoal(goal.id)}
                        aria-label={`Delete goal ${goal.title}`}
                        className="rounded-full p-1 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-soft)]">
                      <div
                        className="h-full rounded-full bg-[var(--accent)] transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="space-y-1 pt-0.5">
                      {goal.steps.map((step, sIdx) => (
                        <button
                          key={`${goal.id}-s-${sIdx}`}
                          type="button"
                          onClick={() => handleToggleGoalStep(goal.id, sIdx, !step.done)}
                          className="flex w-full items-center gap-2 rounded-xl px-1.5 py-1 text-left hover:bg-[var(--bg-surface-soft)]"
                        >
                          <span
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                              step.done
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                                : 'border-[var(--border-soft)] bg-[var(--bg-surface)]'
                            }`}
                          >
                            {step.done && <Check className="h-2.5 w-2.5" strokeWidth={2.6} />}
                          </span>
                          <span
                            className={`text-[12.5px] ${
                              step.done
                                ? 'line-through text-[var(--ink-muted)]'
                                : 'text-[var(--ink-primary)]'
                            }`}
                          >
                            {step.text}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </section>

          {/* Reminders Section */}
          <section className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                <Bell className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>Reminders</span>
              </div>
              <button
                type="button"
                onClick={() => setShowReminderForm((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] transition hover:opacity-90"
              >
                <Plus className="h-3 w-3" />
                <span>Add Reminder</span>
              </button>
            </div>

            {showReminderForm && (
              <form
                onSubmit={(e) => void handleAddReminder(e)}
                className="mochi-clay rounded-[20px] p-3.5 space-y-2"
              >
                <input
                  type="text"
                  value={newReminderTitle}
                  onChange={(e) => setNewReminderTitle(e.target.value)}
                  placeholder="Reminder (e.g. Call dentist)"
                  className="w-full rounded-xl bg-[var(--bg-surface-soft)] px-3 py-2 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]/75 focus:outline-none"
                />
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={10080}
                    value={newReminderMinutes}
                    onChange={(e) => setNewReminderMinutes(e.target.value)}
                    aria-label="In minutes"
                    className="w-24 rounded-xl bg-[var(--bg-surface-soft)] px-3 py-1.5 text-[12.5px] text-[var(--ink-primary)] focus:outline-none"
                  />
                  <span className="text-[12px] text-[var(--ink-muted)]">min</span>
                  <select
                    value={newReminderRepeat}
                    onChange={(e) => setNewReminderRepeat(e.target.value as ReminderRepeat)}
                    aria-label="Repeat cadence"
                    className="ml-auto rounded-xl bg-[var(--bg-surface-soft)] px-2.5 py-1.5 text-[12px] text-[var(--ink-primary)] focus:outline-none"
                  >
                    <option value="none">Once</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                  </select>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowReminderForm(false)}
                    className="rounded-full bg-[var(--bg-surface-soft)] px-3 py-1 text-[11.5px] text-[var(--ink-muted)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-full bg-[var(--accent)] px-3.5 py-1 text-[11.5px] font-medium text-[var(--accent-ink)]"
                  >
                    Save
                  </button>
                </div>
              </form>
            )}

            {reminders.length === 0 ? (
              <div className="mochi-clay rounded-[20px] p-3.5 text-[12.5px] text-[var(--ink-muted)]">
                No reminders scheduled.
              </div>
            ) : (
              reminders.map((rem) => (
                <div
                  key={rem.id}
                  className="mochi-clay flex items-center justify-between gap-2 rounded-[20px] p-3.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                      {rem.title}
                    </p>
                    <p className="text-[11px] text-[var(--ink-muted)]">
                      {new Date(rem.triggerAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      {rem.repeat !== 'none' ? ` • ${rem.repeat}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteReminder(rem.id)}
                    aria-label={`Delete reminder ${rem.title}`}
                    className="rounded-full p-1.5 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </section>

          {/* Checklist Tasks Section */}
          <section className="space-y-2">
            <div className="flex items-center gap-1.5 px-1 text-[12px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
              <CheckSquare className="h-3.5 w-3.5 text-[var(--ok)]" />
              <span>Tasks</span>
            </div>
            {tasks.map((task) => (
              <button
                key={task.id}
                type="button"
                onClick={() =>
                  setTasks((prev) =>
                    prev.map((t) => (t.id === task.id ? { ...t, done: !t.done } : t))
                  )
                }
                className="mochi-clay flex w-full items-center gap-3 rounded-[20px] p-3.5 text-left"
              >
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                    task.done
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-ink)]'
                      : 'border-[var(--border-soft)] bg-[var(--bg-surface)]'
                  }`}
                >
                  {task.done && <Check className="h-3.5 w-3.5" strokeWidth={2.5} />}
                </span>
                <span
                  className={`text-[13.5px] ${
                    task.done
                      ? 'line-through text-[var(--ink-muted)]'
                      : 'text-[var(--ink-primary)]'
                  }`}
                >
                  {task.label}
                </span>
              </button>
            ))}
          </section>
        </div>
      )}

      {activeTab === 'widgets' && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="mochi-clay rounded-[22px] p-4 text-left hover:opacity-95 transition"
            >
              <Cpu className="h-5 w-5 text-[var(--accent)]" />
              <p className="mt-2.5 text-[13.5px] font-semibold text-[var(--ink-primary)]">
                GPU Monitor
              </p>
              <p className="mt-0.5 text-[11.5px] text-[var(--ink-muted)]">
                {hardware.vramUsedGb} GB • {hardware.tokensPerSec} tok/s
              </p>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('chat');
                void handleSendMessage('Scan /storage/photos/ for new travel photos.');
              }}
              className="mochi-clay rounded-[22px] p-4 text-left hover:opacity-95 transition"
            >
              <FolderOpen className="h-5 w-5 text-[var(--ok)]" />
              <p className="mt-2.5 text-[13.5px] font-semibold text-[var(--ink-primary)]">
                Photo Scanner
              </p>
              <p className="mt-0.5 text-[11.5px] text-[var(--ink-muted)]">/storage/photos/</p>
            </button>
          </div>

          {/* Activity & Audit Log Card */}
          <section className="mochi-clay rounded-[22px] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Activity className="h-4 w-4 text-[var(--accent)]" />
                <h2 className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
                  Activity &amp; Audit Log
                </h2>
              </div>
              {settings.useAgentServer && (
                <button
                  type="button"
                  onClick={handleRefreshActivity}
                  aria-label="Refresh activity log"
                  className="rounded-full p-1.5 text-[var(--ink-muted)] hover:bg-[var(--bg-surface-soft)] hover:text-[var(--ink-primary)]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${activityLoading ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>

            {!settings.useAgentServer ? (
              <p className="text-[12px] text-[var(--ink-muted)] leading-relaxed">
                Enable Agent Server in Settings to view live tool executions, approvals, and
                response timings.
              </p>
            ) : activityLoading && activityLog.length === 0 ? (
              <div className="flex items-center gap-2 py-2 text-[12px] text-[var(--ink-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Loading activity log…</span>
              </div>
            ) : activityLog.length === 0 ? (
              <p className="text-[12px] text-[var(--ink-muted)]">No recent activity recorded yet.</p>
            ) : (
              <div className="space-y-1.5 max-h-[260px] overflow-y-auto">
                {activityLog.slice(0, 15).map((entry) => {
                  const isDenied =
                    entry.status === 'denied' ||
                    entry.status === 'blocked' ||
                    entry.status === 'rejected' ||
                    entry.status === 'error';
                  const isPending = entry.status === 'pending';
                  return (
                    <div
                      key={entry.id}
                      className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-surface-soft)] px-3 py-2 text-[12px]"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-[var(--ink-primary)]">
                          {entry.tool}
                        </p>
                        {entry.path && (
                          <p className="truncate text-[11px] text-[var(--ink-muted)]">
                            {entry.path}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {typeof entry.durationMs === 'number' && (
                          <span className="text-[10.5px] text-[var(--ink-muted)]">
                            {Math.round(entry.durationMs)}ms
                          </span>
                        )}
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                            isDenied
                              ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                              : isPending
                                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'bg-[var(--ok-soft)] text-[var(--ok)]'
                          }`}
                        >
                          {entry.status}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
