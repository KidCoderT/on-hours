import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useRecordingVisibility } from "../../hooks/useRecordingVisibility";
import { useSettings } from "../../hooks/useSettings";
import type { Task } from "../../lib/db";
import { fmtHMM } from "../../lib/format";
import { ACT, HIDE, NAME_MAX, NOTE_MAX, READY, SHOW, taskColor, UI, type TasksAct, type TasksShow, type TasksUi } from "../../lib/tasks";
import "./tasks.css";

/** Off the tab this long with the list open (and not typing): it folds back to the strip. */
const FOLD_MS = 400;

const icon = (d: string) => (
  <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
const PENCIL = icon("M8 2l2 2-6 6H2V8z");
const BIN = icon("M2.5 3.5h7M4.5 3.5V2h3v1.5M3.5 3.5l.5 6.5h4l.5-6.5");
// An SVG plus: the fullwidth "＋" falls back to a CJK font and throws "Add a task" off centre.
const PLUS = icon("M6 2.5v7M2.5 6h7");

type Draft = { id: number | "new"; name: string; note: string };

const send = (a: TasksAct) => void emitTo("main", ACT, a).catch((e) => console.error("could not send the task change", e));

/**
 * The task tab on the pill's top edge. The strip shows the task being worked on (or "+ Add a task");
 * clicking it opens the list: pick, tick, edit, delete, add (up to the "Open tasks" setting). The pill does the work
 * (pill/useTasks.ts). Design preview in a plain browser: ?window=tasks.
 */
function TasksWindow() {
  const [show, setShow] = useState<TasksShow | null>(preview);
  const [open, setOpen] = useState(!isTauri() && new URLSearchParams(location.search).get("open") !== "0");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [asking, setAsking] = useState<number | null>(null); // delete: "sure?"
  const [hover, setHover] = useState(false);
  const [now, setNow] = useState(Date.now());
  // "gone": tucked behind the pill (hidden, or about to be). "in": slid out.
  const [phase, setPhase] = useState<"in" | "gone">(isTauri() ? "gone" : "in");
  const root = useRef<HTMLDivElement>(null);
  useRecordingVisibility(useSettings());

  const reset = () => {
    setOpen(false);
    setDraft(null);
    setAsking(null);
  };

  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    let frame = 0;
    const offs = [
      win.listen<TasksShow>(SHOW, (e) => {
        setShow(e.payload);
        // Slide out once the window is on screen: a hidden window gets no frames, so this waits for it.
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => setPhase("in"))));
      }),
      win.listen(HIDE, () => {
        cancelAnimationFrame(frame); // a slide-out still waiting must not undo this
        setPhase("gone"); // slides back behind the pill; the pill hides the window after OUT_MS
        reset();
        setHover(false);
      }),
    ];
    Promise.all(offs).then(() => emitTo("main", READY)).catch((e) => console.error("could not reach the pill", e));
    return () => offs.forEach((o) => o.then((off) => off()));
  }, []);

  // The current task's time counts up live, while the tab is out.
  useEffect(() => {
    if (phase === "gone" || show?.liveFrom == null || show.current === null) return;
    setNow(Date.now()); // it stood still while hidden
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [phase, show?.liveFrom, show?.current]);

  // The window can't take the keyboard (focusable: false), so hovering never steals it from the
  // app you're in. Only while typing a task does it become focusable, and take focus.
  const typing = draft !== null;
  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    (typing ? win.setFocusable(true).then(() => win.setFocus()) : win.setFocusable(false)).catch((e) => console.error("could not change the task tab's focus", e));
  }, [typing]);

  // Fold the list once the mouse has been off it a moment, unless typing.
  useEffect(() => {
    if (hover || !open || draft || asking !== null || !isTauri()) return;
    const id = setTimeout(() => setOpen(false), FOLD_MS);
    return () => clearTimeout(id);
  }, [hover, open, draft, asking]);

  // Tell the pill what keeps the tab up, and how tall to make the window.
  useLayoutEffect(() => {
    if (!isTauri() || !root.current) return;
    const report = () => {
      const ui: TasksUi = { hover, editing: draft !== null || asking !== null, height: Math.ceil(root.current!.getBoundingClientRect().height) };
      void emitTo("main", UI, ui).catch(() => { });
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(root.current);
    return () => ro.disconnect();
  }, [hover, draft, asking, open, show]);

  if (!show) return null;
  const { tasks, ms, current, liveFrom, full, theme, below } = show;
  const timeOf = (t: Task) => (ms[t.id] ?? 0) + (t.id === current && liveFrom !== null ? Math.max(0, now - liveFrom) : 0);
  // No "0:00" on a task not worked on yet: a time shows from its first minute, or once it's running.
  const started = (t: Task) => timeOf(t) >= 60_000 || (t.id === current && liveFrom !== null);
  const cur = tasks.find((t) => t.id === current);
  const openTasks = tasks.filter((t) => t.done_ms === null);
  const ticked = tasks.filter((t) => t.done_ms !== null);

  const startDraft = (d: Draft) => {
    setOpen(true);
    setAsking(null);
    setDraft(d);
  };
  const saveDraft = () => {
    if (!draft) return;
    const name = draft.name.trim();
    if (name) send(draft.id === "new" ? { do: "add", name, note: draft.note } : { do: "edit", id: draft.id, name, note: draft.note });
    setDraft(null);
  };

  const title = (t: Task) => (t.note ? `${t.name} · ${t.note}` : t.name);
  const label = (t: Task) => (
    <span className="t-name">
      {t.name}
      {t.note && <i> · {t.note}</i>}
    </span>
  );
  const dot = (t: Task) => <span className="t-dot" style={{ background: taskColor(t) }} aria-hidden="true" />;

  const editor = (
    <form className="t-row t-edit" onSubmit={(e) => (e.preventDefault(), saveDraft())} onKeyDown={(e) => e.key === "Escape" && setDraft(null)}>
      <input autoFocus aria-label="Task" placeholder="Task" maxLength={NAME_MAX} value={draft?.name ?? ""} onChange={(e) => setDraft((d) => d && { ...d, name: e.target.value })} />
      <input aria-label="Note (optional)" placeholder="note" maxLength={NOTE_MAX} value={draft?.note ?? ""} onChange={(e) => setDraft((d) => d && { ...d, note: e.target.value })} />
      <button type="submit" hidden />
    </form>
  );

  const row = (t: Task) => {
    if (draft?.id === t.id) return <div key={t.id}>{editor}</div>;
    if (asking === t.id) {
      const spent = timeOf(t);
      return (
        <div key={t.id} className="t-row t-ask">
          <span className="t-name">Delete? {spent >= 60_000 ? `${fmtHMM(spent)} stays untagged` : ""}</span>
          <button type="button" className="t-text danger" onClick={() => (send({ do: "delete", id: t.id }), setAsking(null))}>Delete</button>
          <button type="button" className="t-text" onClick={() => setAsking(null)}>Keep</button>
        </div>
      );
    }
    const done = t.done_ms !== null;
    return (
      <div key={t.id} className="t-row" data-current={t.id === current} data-done={done}>
        <button type="button" className="t-box" role="checkbox" aria-checked={done} aria-label={done ? `Not done: ${t.name}` : `Done: ${t.name}`}
          disabled={done && full} title={done && full ? "Tick another off first" : undefined}
          onClick={() => send({ do: done ? "untick" : "tick", id: t.id })} />
        {dot(t)}
        <button type="button" className="t-pick" disabled={done} onClick={() => (send({ do: "pick", id: t.id }), setOpen(false))} title={title(t)}>
          {label(t)}
        </button>
        {started(t) && <span className="t-time">{fmtHMM(timeOf(t))}</span>}
        <span className="t-tools">
          {!done && <button type="button" className="t-icon" aria-label={`Edit ${t.name}`} onClick={() => startDraft({ id: t.id, name: t.name, note: t.note })}>{PENCIL}</button>}
          <button type="button" className="t-icon" aria-label={`Delete ${t.name}`} onClick={() => setAsking(t.id)}>{BIN}</button>
        </span>
      </div>
    );
  };

  const add = <button type="button" className="t-row t-ghost" onClick={() => startDraft({ id: "new", name: "", note: "" })}>{PLUS}Add a task</button>;

  // Folded: one strip. The task being worked on, or an invitation.
  const strip = cur ? (
    <div className="t-row" data-current="true">
      <button type="button" className="t-box" role="checkbox" aria-checked={false} aria-label={`Done: ${cur.name}`} onClick={() => send({ do: "tick", id: cur.id })} />
      {dot(cur)}
      <button type="button" className="t-pick" onClick={() => setOpen(true)} title={title(cur)}>{label(cur)}</button>
      <span className="t-time">{fmtHMM(timeOf(cur))}</span>
    </div>
  ) : openTasks.length ? (
    <button type="button" className="t-row t-ghost" onClick={() => setOpen(true)}>Pick a task</button>
  ) : add;

  const list = (
    <>
      {openTasks.map(row)}
      {current !== null && (
        <button type="button" className="t-row t-ghost" onClick={() => (send({ do: "pick", id: null }), setOpen(false))}>No task</button>
      )}
      {draft?.id === "new" ? editor : full ? (
        <div className="t-row t-hint">Tick one off to add another</div>
      ) : add}
      {ticked.length > 0 && <div className="t-sep">Done today</div>}
      {ticked.map(row)}
    </>
  );

  return (
    <div className="t-stage" data-below={below}>
      <div ref={root} className="tasks" data-theme={theme} data-open={open} data-phase={phase} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
        onKeyDown={(e) => e.key === "Escape" && !draft && reset()}>
        {open ? list : strip}
      </div>
    </div>
  );
}

/** In a plain browser, ?window=tasks shows a sample list, for design work. */
const preview: TasksShow | null = ((): TasksShow | null => {
  if (isTauri()) return null;
  const q = new URLSearchParams(location.search);
  const task = (id: number, name: string, note: string, color: number, done: boolean): Task => ({ id, name, note, color, made_ms: 0, done_ms: done ? 1 : null });
  const tasks = [task(1, "Client site", "header fix", 0, false), task(2, "Client site", "footer", 0, false), task(3, "On Hours", "tasks", 1, false), task(4, "Email", "", 2, false), task(5, "Invoices", "", 3, true)];
  if (q.get("empty") === "1") return { tasks: [], ms: {}, current: null, liveFrom: null, full: false, theme: q.get("theme") ?? "baseline", below: false };
  return { tasks, ms: { 1: 72 * 60_000, 2: 40 * 60_000, 3: 55 * 60_000, 5: 20 * 60_000 }, current: 1, liveFrom: Date.now(), full: true, theme: q.get("theme") ?? "baseline", below: q.get("below") === "1" };
})();

export default TasksWindow;
