import { useEffect, useRef, useState } from 'react';
import type { AppSettings } from '../types';
import {
  apiCreateNote,
  apiCreateWorkspaceTask,
  apiDeleteNote,
  apiDeleteReminder,
  apiDeleteWorkspaceTask,
  apiListNotes,
  apiListReminders,
  apiListRoutines,
  apiListWorkspaceTasks,
  apiPromoteNote,
  apiUpdateNote,
  apiUpdateWorkspaceTask,
  type Reminder,
  type SavedRoutineItem,
  type WorkspaceNote,
  type WorkspaceTaskItem,
} from '../lib/workspaceClient';
import { loadPersistedList, savePersistedList } from '../lib/localData';

const TASKS_KEY = 'muse-local:own-tasks:v1';
const NOTES_KEY = 'muse-local:own-notes:v1';
/** Where "Save to tasks" and "Save to notes" used to put things. No screen ever showed them. */
const OLD_TASKS_KEY = 'muse-local:tasks:v1';
const OLD_NOTES_KEY = 'muse-local:notebook:v1';

let seq = 0;
const localId = () => `local-${Date.now()}-${++seq}`;
const isLocal = (item: { id: string }) => item.id.startsWith('local-');

type NewTask = { title: string; priority: 'low' | 'med' | 'high'; dueDate: string | null; done?: boolean };
type NewNote = { kind: 'note' | 'idea'; title: string; body: string; tags: string[] };

const makeTask = (input: NewTask): WorkspaceTaskItem => {
  const now = Date.now();
  return { done: false, ...input, id: localId(), createdAt: now, updatedAt: now };
};
const makeNote = (input: NewNote): WorkspaceNote => {
  const now = Date.now();
  return { ...input, id: localId(), pinned: false, createdAt: now, updatedAt: now };
};

async function loadOwn(): Promise<{ tasks: WorkspaceTaskItem[]; notes: WorkspaceNote[] }> {
  const [tasks, notes, oldTasks, oldNotes] = await Promise.all([
    loadPersistedList<WorkspaceTaskItem>(TASKS_KEY, []),
    loadPersistedList<WorkspaceNote>(NOTES_KEY, []),
    loadPersistedList<{ id: string; label: string; done: boolean }>(OLD_TASKS_KEY, []),
    loadPersistedList<{ id: string; title: string; summary: string }>(OLD_NOTES_KEY, []),
  ]);
  const own = {
    // "srv-" ones are copies of what the server moves over by itself.
    tasks: [
      ...tasks,
      ...oldTasks
        .filter((t) => !t.id.startsWith('srv-'))
        .map((t) => makeTask({ title: t.label, done: t.done, priority: 'med', dueDate: null })),
    ],
    notes: [
      ...notes,
      ...oldNotes
        .filter((n) => !n.id.startsWith('srv-'))
        .map((n) => makeNote({ kind: 'note', title: n.title, body: n.summary, tags: [] })),
    ],
  };
  await Promise.all([savePersistedList(TASKS_KEY, own.tasks), savePersistedList(NOTES_KEY, own.notes)]);
  await Promise.all([savePersistedList(OLD_TASKS_KEY, []), savePersistedList(OLD_NOTES_KEY, [])]);
  return own;
}

/**
 * Notes, tasks, reminders and routines on the PC. Reloads whenever `refreshKey` changes.
 * Anything made while the PC can't be reached stays on this device and is sent over on a later reload.
 */
export function useWorkspace(
  { useAgentServer, agentServerUrl: base, deviceToken: token }: Pick<AppSettings, 'useAgentServer' | 'agentServerUrl' | 'deviceToken'>,
  refreshKey: string,
) {
  const [ready, setReady] = useState(false);
  const [ownTasks, setOwnTasks] = useState<WorkspaceTaskItem[]>([]);
  const [ownNotes, setOwnNotes] = useState<WorkspaceNote[]>([]);
  const [pcTasks, setPcTasks] = useState<WorkspaceTaskItem[]>([]);
  const [pcNotes, setPcNotes] = useState<WorkspaceNote[]>([]);
  const [wsRoutines, setWsRoutines] = useState<SavedRoutineItem[]>([]);
  const [wsReminders, setWsReminders] = useState<Reminder[]>([]);
  const own = useRef({ tasks: ownTasks, notes: ownNotes });
  const sending = useRef(false);

  useEffect(() => {
    void loadOwn().then((o) => {
      setOwnTasks((prev) => [...prev, ...o.tasks]);
      setOwnNotes((prev) => [...prev, ...o.notes]);
      setReady(true);
    });
  }, []);

  useEffect(() => {
    own.current = { tasks: ownTasks, notes: ownNotes };
    if (!ready) return;
    void savePersistedList(TASKS_KEY, ownTasks);
    void savePersistedList(NOTES_KEY, ownNotes);
  }, [ready, ownTasks, ownNotes]);

  useEffect(() => {
    if (!useAgentServer || !ready) return;
    const load = async () => {
      const [tasks, notes] = await Promise.all([apiListWorkspaceTasks(base, token), apiListNotes(base, token)]);
      setPcTasks(tasks);
      setPcNotes(notes);
      if (sending.current) return;
      sending.current = true;
      try {
        for (const t of own.current.tasks) {
          if (!tasks.some((x) => x.title === t.title)) {
            const made = await apiCreateWorkspaceTask(base, token, t);
            setPcTasks((prev) => [made, ...prev]);
          }
          setOwnTasks((prev) => prev.filter((x) => x.id !== t.id));
        }
        for (const n of own.current.notes) {
          if (!notes.some((x) => x.title === n.title && x.body === n.body)) {
            const made = await apiCreateNote(base, token, n);
            setPcNotes((prev) => [made, ...prev]);
          }
          setOwnNotes((prev) => prev.filter((x) => x.id !== n.id));
        }
      } finally {
        sending.current = false;
      }
    };
    void load().catch(() => {});
    void apiListRoutines(base, token).then(setWsRoutines).catch(() => {});
    void apiListReminders(base, token).then(setWsReminders).catch(() => {});
  }, [useAgentServer, base, token, ready, refreshKey]);

  const handleWsCreateNote = async (input: NewNote) => {
    if (useAgentServer) {
      try {
        const created = await apiCreateNote(base, token, input);
        setPcNotes((prev) => [created, ...prev]);
        return;
      } catch {
        // Keep it here for now
      }
    }
    setOwnNotes((prev) => [makeNote(input), ...prev]);
  };

  const handleWsUpdateNote = async (id: string, patch: Partial<Pick<WorkspaceNote, 'kind' | 'title' | 'body' | 'tags' | 'pinned'>>) => {
    const change = (prev: WorkspaceNote[]) => prev.map((n) => (n.id === id ? { ...n, ...patch, updatedAt: Date.now() } : n));
    setOwnNotes(change);
    setPcNotes(change);
    if (!isLocal({ id })) void apiUpdateNote(base, token, id, patch).catch(() => {});
  };

  const handleWsDeleteNote = async (note: WorkspaceNote) => {
    setOwnNotes((prev) => prev.filter((n) => n.id !== note.id));
    setPcNotes((prev) => prev.filter((n) => n.id !== note.id));
    if (!isLocal(note)) void apiDeleteNote(base, token, note.id).catch(() => {});
  };

  const handleWsCreateTask = async (input: NewTask) => {
    if (useAgentServer) {
      try {
        const created = await apiCreateWorkspaceTask(base, token, input);
        setPcTasks((prev) => [created, ...prev]);
        return;
      } catch {
        // Keep it here for now
      }
    }
    setOwnTasks((prev) => [makeTask(input), ...prev]);
  };

  const handleWsPromoteNote = async (note: WorkspaceNote) => {
    if (useAgentServer && !isLocal(note)) {
      try {
        const task = await apiPromoteNote(base, token, note.id);
        setPcTasks((prev) => [task, ...prev]);
        return;
      } catch {
        // Make the task here instead
      }
    }
    await handleWsCreateTask({ title: note.title, priority: 'med', dueDate: null });
  };

  const handleWsUpdateTask = async (id: string, patch: Partial<Pick<WorkspaceTaskItem, 'title' | 'done' | 'priority' | 'dueDate'>>) => {
    const change = (prev: WorkspaceTaskItem[]) => prev.map((t) => (t.id === id ? { ...t, ...patch, updatedAt: Date.now() } : t));
    setOwnTasks(change);
    setPcTasks(change);
    if (!isLocal({ id })) void apiUpdateWorkspaceTask(base, token, id, patch).catch(() => {});
  };

  const handleWsDeleteTask = async (task: WorkspaceTaskItem) => {
    setOwnTasks((prev) => prev.filter((t) => t.id !== task.id));
    setPcTasks((prev) => prev.filter((t) => t.id !== task.id));
    if (!isLocal(task)) void apiDeleteWorkspaceTask(base, token, task.id).catch(() => {});
  };

  const handleWsDeleteReminder = async (id: string) => {
    setWsReminders((prev) => prev.filter((r) => r.id !== id));
    void apiDeleteReminder(base, token, id).catch(() => {});
  };

  return {
    wsNotes: useAgentServer ? [...ownNotes, ...pcNotes] : ownNotes,
    wsTasks: useAgentServer ? [...ownTasks, ...pcTasks] : ownTasks,
    wsRoutines,
    wsReminders: useAgentServer ? wsReminders : [],
    handleWsCreateNote,
    handleWsUpdateNote,
    handleWsDeleteNote,
    handleWsPromoteNote,
    handleWsCreateTask,
    handleWsUpdateTask,
    handleWsDeleteTask,
    handleWsDeleteReminder,
  };
}
