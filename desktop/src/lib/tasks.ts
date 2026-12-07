// The task tab: a small window flush on the pill's top edge (below it at the top of the screen).
// Like the away bubble, the pill owns the state and the database (pill/useTasks.ts) and places the
// window; the tab (windows/tasks/TasksWindow.tsx) only draws, and sends back what was clicked.
import type { Task } from "./db";

/** Task colours, by the index stored on each task. Read on the pill's surface in light and dark. */
export const TASK_COLORS = ["#d9822b", "#3b82c4", "#8a5cc7", "#2f9e6e", "#c74a6b", "#b8a02a", "#3aa6b0", "#7a6f62"];

export const NAME_MAX = 40;
export const NOTE_MAX = 60;

/** Pill → tab: everything it draws. `liveFrom`: the current task's open session counts from here. */
export type TasksShow = {
  tasks: Task[]; // open, then ticked today
  ms: Record<number, number>; // finished time today per task id
  current: number | null; // the task being worked on now (running only)
  liveFrom: number | null;
  full: boolean; // 4 open: no adding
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
