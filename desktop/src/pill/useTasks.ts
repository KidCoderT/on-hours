import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import { currentMonitor, getCurrentWindow, Window } from "@tauri-apps/api/window";
import { addTask, deleteTask, editTask, taskMsBetween, tasksFor, tickTask, untickTask, type Task } from "../lib/db";
import { ACT, HIDE, OUT_MS, TUCK, NAME_MAX, NOTE_MAX, READY, SHOW, UI, type TasksAct, type TasksShow, type TasksUi } from "../lib/tasks";

/** Hover the pill this long before the "+ Add a task" tab shows: passing over it shows nothing. */
const SHOW_MS = 250;
/** Off both the pill and the tab this long before it hides: covers the trip across the seam. */
const HIDE_MS = 400;
/** The tab is this much narrower than the pill on each side (CSS px), so it reads as a tab. */
const INSET = 12;

type Timer = {
  running: boolean;
  openTask: number | null;
  openStart: number | null;
  todayFrom: number;
  dayEnd: number;
  synced: number;
  ready: boolean;
  work: (id: number | null) => Promise<void>;
  forgetTask: (id: number) => void;
};

/**
 * The task tab: loads today's tasks, carries out the tab's clicks, and shows, hides and places its
 * window. The pill window itself never moves or grows for it (design/PLAN_TASKS.md).
 * `blocked`: never shown now (alarm, away bubble, done for today, not loaded).
 */
export function useTasks(t: Timer, opts: { theme: string; blocked: boolean; max: number }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [ms, setMs] = useState<Record<number, number>>({});
  const [version, setVersion] = useState(0); // bump to reload after a task write
  const [hoverPill, setHoverPill] = useState(false);
  const [ui, setUi] = useState<TasksUi>({ hover: false, editing: false, height: 30 });
  const [shown, setShown] = useState(false);
  const [tabReady, setTabReady] = useState(0); // bumped when the tab (re)loads: send it everything again
  const [below, setBelow] = useState(false);
  const live = isTauri();
  const shownRef = useRef(false);
  shownRef.current = shown;

  // Today's tasks and their finished time. Reloaded on every session change, so a pause or a switch
  // moves the running time into the finished sums.
  useEffect(() => {
    if (!live || !t.ready) return;
    Promise.all([tasksFor(t.todayFrom), taskMsBetween(t.todayFrom, t.dayEnd)])
      .then(([list, byId]) => {
        setTasks(list);
        // The carried task was ticked or deleted elsewhere (or before a restart): stop carrying it.
        const id = t.openTask;
        if (id !== null && !list.some((x) => x.id === id && x.done_ms === null)) t.forgetTask(id);
        setMs(Object.fromEntries([...byId].filter(([id]) => id !== null)));
      })
      .catch((e) => console.error("could not load tasks", e));
  }, [live, t.ready, t.todayFrom, t.dayEnd, t.running, t.openStart, t.openTask, t.synced, version]);

  const open = tasks.filter((x) => x.done_ms === null).length;
  const pinned = t.openTask !== null; // a task picked, running or paused: the tab stays
  const want = live && !opts.blocked && (pinned || hoverPill || ui.hover || ui.editing);

  useEffect(() => {
    if (want === shown) return;
    const delay = want ? (pinned || ui.hover ? 0 : SHOW_MS) : opts.blocked ? 0 : HIDE_MS;
    const id = setTimeout(() => setShown(want), delay);
    return () => clearTimeout(id);
  }, [want, shown, pinned, ui.hover, opts.blocked]);

  // Put the tab on the pill's top edge, centred, as tall as it says, its edge tucked behind the pill
  // (set_bounds keeps it under the pill). No room above (the pill at the top of the screen): below.
  const place = async () => {
    const pill = getCurrentWindow();
    const [pos, size, scale, monitor] = await Promise.all([pill.outerPosition(), pill.outerSize(), pill.scaleFactor(), currentMonitor()]);
    const w = size.width - Math.round(2 * INSET * scale); // the window's width: the alarm grows it
    const h = Math.round(ui.height * scale);
    const area = monitor?.workArea;
    const tuck = Math.round(TUCK * scale);
    const under = !!area && pos.y + tuck - h < area.position.y;
    setBelow(under);
    await invoke("set_bounds", { label: "tasks", x: pos.x + Math.round(INSET * scale), y: under ? pos.y + size.height - tuck : pos.y + tuck - h, width: w, height: h });
  };

  const latest = useRef({ place });
  latest.current = { place };

  useEffect(() => {
    if (!live) return;
    // Superseded by a newer show/hide: stop. Without this a late HIDE (sent after its window lookup)
    // could land after the next SHOW and leave the tab on screen but tucked away for good.
    let stale = false;
    (async () => {
      const tab = await Window.getByLabel("tasks");
      if (!tab || stale) return;
      if (!shown) {
        await emitTo("tasks", HIDE); // it slides back behind the pill
        await new Promise((r) => setTimeout(r, OUT_MS));
        if (!stale) await tab.hide(); // unless it was wanted back meanwhile
        return;
      }
      await latest.current.place();
      await tab.show(); // focusable: false until typing (tauri.conf.json): showing it never takes the keyboard
      await latest.current.place(); // showing can raise it over the pill: back behind
    })().catch((e) => console.error("could not show the task tab", e));
    return () => {
      stale = true;
    };
  }, [live, shown, tabReady]); // tabReady: at startup the tab's window may not exist yet (no tab above): again once it does

  // Keep it on the pill as the tab grows. The pill's own moves and resizes (a drag, a style change, the
  // alarm's grow) are followed below, only while the tab is out: a hidden tab is placed as it shows.
  useEffect(() => {
    if (live && shown) latest.current.place().catch((e) => console.error("could not place the task tab", e));
  }, [live, shown, ui.height, ui.editing]); // editing: typing activates the tab, which raises it
  useEffect(() => {
    if (!live) return;
    const pill = getCurrentWindow();
    const follow = () => void (shownRef.current && latest.current.place().catch(() => { }));
    const offs = [pill.onMoved(follow), pill.onResized(follow), pill.onScaleChanged(follow)];
    return () => offs.forEach((o) => o.then((off) => off()));
  }, [live]);

  // What the tab draws.
  useEffect(() => {
    if (!live || !shown) return;
    const show: TasksShow = { tasks, ms, current: t.openTask, liveFrom: t.openStart === null ? null : Math.max(t.openStart, t.todayFrom), full: open >= opts.max, theme: opts.theme, below };
    emitTo("tasks", SHOW, show).catch((e) => console.error("could not update the task tab", e));
  }, [live, shown, tasks, ms, t.openTask, t.openStart, t.todayFrom, open, opts.max, opts.theme, below, tabReady]);

  // The tab's clicks. Text is checked here too: the tab is ours, but the DB keeps the limits.
  const act = async (a: TasksAct) => {
    const now = Date.now();
    const clean = (s: string, max: number) => s.trim().slice(0, max);
    if (a.do === "pick") await t.work(a.id);
    if (a.do === "add") {
      const name = clean(a.name, NAME_MAX);
      if (!name) return;
      await addTask(name, clean(a.note, NOTE_MAX), now, opts.max);
    }
    if (a.do === "edit") {
      const name = clean(a.name, NAME_MAX);
      if (name) await editTask(a.id, name, clean(a.note, NOTE_MAX));
    }
    if (a.do === "tick") {
      await tickTask(a.id, now);
      if (t.openTask === a.id) await t.work(null); // the timer keeps going (if it was), untagged until the next pick
    }
    if (a.do === "untick") await untickTask(a.id, opts.max);
    if (a.do === "delete") {
      await deleteTask(a.id);
      t.forgetTask(a.id);
    }
    setVersion((n) => n + 1);
  };
  const acts = useRef(act);
  acts.current = act;

  useEffect(() => {
    if (!live) return;
    const pill = getCurrentWindow();
    const offs = [
      pill.listen<TasksAct>(ACT, (e) => void acts.current(e.payload).catch((err) => console.error("task change failed", err))),
      pill.listen<TasksUi>(UI, (e) => setUi(e.payload)),
      pill.listen(READY, () => setTabReady((n) => n + 1)),
    ];
    return () => offs.forEach((o) => o.then((off) => off()));
  }, [live]);

  return { onPillEnter: () => setHoverPill(true), onPillLeave: () => setHoverPill(false) };
}
