import { useEffect, useState } from "react";
import { addSession, deleteSession, editSession, type Session, type Task } from "../../lib/db";
import { fmtDate, fmtHM, fmtTime } from "../../lib/format";
import { taskColor } from "../../lib/tasks";
import { atWorkDay, workDayOf } from "../../lib/time";
import { problem, TaskOptions, useSessionWrites } from "./SessionEditor";
import type { Draft } from "./WeekTimeline";

type Props = { draft: Draft; sessions: Session[]; tasks: Map<number, Task>; dayStart: string; onDraft: (d: Draft | null) => void; onChanged: () => void };

/** The session picked or drawn on the timeline. Nothing is saved until Save; Esc or Cancel drops the change. */
function SessionCard({ draft, sessions, tasks, dayStart, onDraft, onChanged }: Props) {
  const { error, run } = useSessionWrites(onChanged);
  const [sure, setSure] = useState(false);
  const { id, start, end, task } = draft;
  const day = workDayOf(new Date(start), dayStart); // the day it started: its times are read on that day
  const was = sessions.find((s) => s.id === id);
  const changed = !was || was.start_ms !== start || was.end_ms !== end || (was.task_id ?? null) !== task;
  const why = changed ? problem(sessions, start, end, id ?? undefined) : "";
  const current = tasks.get(task ?? -1);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onDraft(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const close = (saved: boolean) => saved && onDraft(null);
  const save = () => void run(() => (id === null ? addSession(start, end, task) : editSession(id, start, end, task))).then(close);
  // A cleared field sends "": keep the last whole time.
  const time = (label: string, ms: number, set: (ms: number) => void) => (
    <input type="time" aria-label={label} value={fmtTime(ms)} onChange={(e) => e.target.value && set(atWorkDay(day, e.target.value, dayStart))} />
  );

  return (
    <form className="session-card" aria-label={id === null ? "New session" : "Edit session"} onSubmit={(e) => (e.preventDefault(), changed && !why && save())}>
      <div className="sc-head">
        <span className="sc-dot" aria-hidden="true" style={{ background: current && taskColor(current) }} />
        <b>{id === null ? "New session" : "Session"}</b>
        <span>{fmtDate(day, { weekday: "short", month: "short", day: "numeric" })}</span>
        <span className="sc-len">{fmtHM(Math.max(0, end - start))}</span>
      </div>
      <div className="sc-fields">
        {time("Start", start, (ms) => onDraft({ ...draft, start: ms }))}
        <span aria-hidden="true">–</span>
        {time("End", end, (ms) => onDraft({ ...draft, end: ms }))}
        {tasks.size > 0 && (
          <select aria-label="Task" value={task ?? ""} onChange={(e) => onDraft({ ...draft, task: e.target.value ? Number(e.target.value) : null })}>
            <TaskOptions tasks={tasks} />
          </select>
        )}
      </div>
      {(why || error) && <p className="row-error" role="alert">{why || error}</p>}
      <div className="sc-actions">
        {id !== null && (
          <button type="button" className="link danger" onClick={() => (sure ? void run(() => deleteSession(id)).then(close) : setSure(true))} onBlur={() => setSure(false)}>
            {sure ? "Delete it?" : "Delete"}
          </button>
        )}
        <button type="button" className="sc-btn" onClick={() => onDraft(null)}>{changed ? "Cancel" : "Close"}</button>
        <button type="submit" className="sc-btn primary" disabled={!changed || !!why}>{id === null ? "Add" : "Save"}</button>
      </div>
    </form>
  );
}

export default SessionCard;
