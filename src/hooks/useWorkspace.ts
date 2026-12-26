import { useEffect, useState } from 'react';
import type { AppSettings } from '../types';
import {
  apiCreateNote,
  apiCreateWorkspaceTask,
  apiDeleteNote,
  apiDeleteWorkspaceTask,
  apiListNotes,
  apiListRoutines,
  apiListWorkspaceTasks,
  apiPromoteNote,
  apiUpdateNote,
  apiUpdateWorkspaceTask,
  type SavedRoutineItem,
  type WorkspaceNote,
  type WorkspaceTaskItem,
} from '../lib/workspaceClient';

/** Notes, tasks and routines kept on the agent server. Reloads whenever `refreshKey` changes. */
export function useWorkspace(
  settings: Pick<AppSettings, 'useAgentServer' | 'agentServerUrl' | 'deviceToken'>,
  refreshKey: string,
) {
  const [wsNotes, setWsNotes] = useState<WorkspaceNote[]>([]);
  const [wsTasks, setWsTasks] = useState<WorkspaceTaskItem[]>([]);
  const [wsRoutines, setWsRoutines] = useState<SavedRoutineItem[]>([]);

  useEffect(() => {
    if (!settings.useAgentServer) return;
    const base = settings.agentServerUrl;
    const token = settings.deviceToken;
    void apiListNotes(base, token).then(setWsNotes).catch(() => {});
    void apiListWorkspaceTasks(base, token).then(setWsTasks).catch(() => {});
    void apiListRoutines(base, token).then(setWsRoutines).catch(() => {});
  }, [settings.useAgentServer, settings.agentServerUrl, settings.deviceToken, refreshKey]);

  const handleWsCreateNote = async (input: { kind: 'note' | 'idea'; title: string; body: string; tags: string[] }) => {
    if (settings.useAgentServer) {
      try {
        const created = await apiCreateNote(settings.agentServerUrl, settings.deviceToken, input);
        setWsNotes((prev) => [created, ...prev]);
        return;
      } catch {}
    }
    const now = Date.now();
    setWsNotes((prev) => [
      { id: `local-${now}`, ...input, pinned: false, createdAt: now, updatedAt: now },
      ...prev,
    ]);
  };

  const handleWsUpdateNote = async (id: string, patch: Partial<Pick<WorkspaceNote, 'kind' | 'title' | 'body' | 'tags' | 'pinned'>>) => {
    setWsNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch, updatedAt: Date.now() } : n)));
    if (settings.useAgentServer && !id.startsWith('local-')) {
      void apiUpdateNote(settings.agentServerUrl, settings.deviceToken, id, patch).catch(() => {});
    }
  };

  const handleWsDeleteNote = async (note: WorkspaceNote) => {
    setWsNotes((prev) => prev.filter((n) => n.id !== note.id));
    if (settings.useAgentServer && !note.id.startsWith('local-')) {
      void apiDeleteNote(settings.agentServerUrl, settings.deviceToken, note.id).catch(() => {});
    }
  };

  const handleWsPromoteNote = async (note: WorkspaceNote) => {
    if (settings.useAgentServer && !note.id.startsWith('local-')) {
      try {
        const task = await apiPromoteNote(settings.agentServerUrl, settings.deviceToken, note.id);
        setWsTasks((prev) => [task, ...prev]);
        return;
      } catch {}
    }
    const now = Date.now();
    setWsTasks((prev) => [
      { id: `local-task-${now}`, title: note.title, done: false, priority: 'med', dueDate: null, createdAt: now, updatedAt: now },
      ...prev,
    ]);
  };

  const handleWsCreateTask = async (input: { title: string; priority: 'low' | 'med' | 'high'; dueDate: string | null }) => {
    if (settings.useAgentServer) {
      try {
        const created = await apiCreateWorkspaceTask(settings.agentServerUrl, settings.deviceToken, input);
        setWsTasks((prev) => [created, ...prev]);
        return;
      } catch {}
    }
    const now = Date.now();
    setWsTasks((prev) => [
      { id: `local-task-${now}`, ...input, done: false, createdAt: now, updatedAt: now },
      ...prev,
    ]);
  };

  const handleWsUpdateTask = async (id: string, patch: Partial<Pick<WorkspaceTaskItem, 'title' | 'done' | 'priority' | 'dueDate'>>) => {
    setWsTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch, updatedAt: Date.now() } : t)));
    if (settings.useAgentServer && !id.startsWith('local-')) {
      void apiUpdateWorkspaceTask(settings.agentServerUrl, settings.deviceToken, id, patch).catch(() => {});
    }
  };

  const handleWsDeleteTask = async (task: WorkspaceTaskItem) => {
    setWsTasks((prev) => prev.filter((t) => t.id !== task.id));
    if (settings.useAgentServer && !task.id.startsWith('local-')) {
      void apiDeleteWorkspaceTask(settings.agentServerUrl, settings.deviceToken, task.id).catch(() => {});
    }
  };

  return {
    wsNotes,
    wsTasks,
    wsRoutines,
    handleWsCreateNote,
    handleWsUpdateNote,
    handleWsDeleteNote,
    handleWsPromoteNote,
    handleWsCreateTask,
    handleWsUpdateTask,
    handleWsDeleteTask,
  };
}
