// The task tab: a small window flush on the pill's top edge (below it at the top of the screen).
// Like the away bubble, the pill owns the state and the database (pill/useTasks.ts) and places the
// window; the tab (windows/tasks/TasksWindow.tsx) only draws, and sends back what was clicked.
import type { Session, Task } from "./db";
import { trimmedTotal } from "./time";

/** Task colours, by the index stored on each task. Read on the pill's surface in light and dark. */
export const TASK_COLORS = ["#d9822b", "#3b82c4", "#8a5cc7", "#2f9e6e", "#c74a6b", "#b8a02a", "#3aa6b0", "#7a6f62"];

export const NAME_MAX = 40;
export const NOTE_MAX = 60;

export const taskColor = (t: { color: number }) => TASK_COLORS[t.color % TASK_COLORS.length];

/** One name's time, cut into its notes. `color` null: untagged. */
export type TaskRow = { name: string; color: string | null; ms: number; notes: { note: string; ms: number; done: boolean }[] };

/**
 * Time per task name in [from, to), most first, untagged last. Names match in any case. The rows add
 * up to the time worked. A note is done when every task with that name and note is ticked.
 */
export function taskRows(sessions: Session[], tasks: Map<number, Task>, from: number, to: number): TaskRow[] {
  const rows = new Map<string, TaskRow>();
  for (const s of sessions) {
    const ms = trimmedTotal([s], from, to);
    if (!ms) continue;
    const t = tasks.get(s.task_id ?? -1);
    const key = t?.name.toLowerCase() ?? ""; // a task's name is never empty
    const row = rows.get(key) ?? { name: t?.name ?? "Untagged", color: t ? taskColor(t) : null, ms: 0, notes: [] };
    rows.set(key, row);
    row.ms += ms;
    let note = row.notes.find((n) => n.note === (t?.note ?? ""));
    if (!note) row.notes.push((note = { note: t?.note ?? "", ms: 0, done: !!t }));
    note.ms += ms;
    if (t?.done_ms == null) note.done = false;
  }
  return [...rows.values()].sort((a, b) => Number(a.color === null) - Number(b.color === null) || b.ms - a.ms);
}

/** Pill → tab: everything it draws. `liveFrom`: the current task's open session counts from here. */
export type TasksShow = {
  tasks: Task[]; // open, then ticked today
  ms: Record<number, number>; // finished time today per task id
  current: number | null; // the task being worked on now (running only)
  liveFrom: number | null;
  full: boolean; // as many open as the "Open tasks" setting allows: no adding
  theme: string;
  below: boolean;
};

/** Tab → pill: a click to carry out. */
export type TasksAct =
  | { do: "pick"; id: number | null }
  | { do: "add"; name: string; note: string }
  | { do: "edit"; id: number; name: string; note: string }
  | { do: "tick" | "untick" | "delete"; id: number };

/** Tab → pill: what keeps it shown, and its height in CSS px (the pill sizes the window to it). */
export type TasksUi = { hover: boolean; editing: boolean; height: number };

/** The tab slides back behind the pill in this long (tasks.css), then the pill hides its window. */
export const OUT_MS = 170;
/** The tab's edge tucks this far (CSS px) behind the pill, so it reads as coming out from behind it (tasks.css --tuck-under). */
export const TUCK = 12;

export const SHOW = "tasks-show";
export const HIDE = "tasks-hide";
export const ACT = "tasks-act";
export const UI = "tasks-ui";
/** Tab → pill: listening now. The tab loads after the pill, so a SHOW sent before this is lost. */
export const READY = "tasks-ready";
