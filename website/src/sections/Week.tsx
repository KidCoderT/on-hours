import { useRef, useState } from "react";
import { useInView } from "motion/react";
import WeekBars from "@app/components/history/WeekBars";
import WeekTasks from "@app/components/history/WeekTasks";
import WeekTimeline, { type Draft } from "@app/components/history/WeekTimeline";
import "@app/components/history/history.css";
import type { Session, Task } from "@app/lib/db";
import { fmtDate, fmtHM, fmtTime } from "@app/lib/format";
import { taskColor, taskRows } from "@app/lib/tasks";
import { Reveal } from "../ui/Reveal";
import { Segmented } from "../ui/Segmented";

const HOUR = 3_600_000;
const MIN = 60_000;
const GOAL = 4 * HOUR;
const TODAY = 4; // Friday: the sample week is in progress

const TASKS = new Map<number, Task>(
  ([[1, "Client site", "header fix", 0], [2, "Client site", "footer", 0], [3, "Email", "", 1], [4, "Invoices", "", 3]] as const)
    .map(([id, name, note, color]) => [id, { id, name, note, color, made_ms: 0, done_ms: id === 4 ? 1 : null }]),
);

// A sample week, Monday first: [day, start hour, start minute, length in minutes, task].
const MONDAY = new Date(2026, 10, 2);
const BLOCKS: [number, number, number, number, number | null][] = [
  [0, 9, 0, 150, 1], [0, 14, 0, 100, 3],
  [1, 10, 30, 120, 1], [1, 15, 0, 90, null],
  [2, 8, 0, 180, 2], [2, 13, 30, 90, 4], [2, 19, 0, 50, 3],
  [3, 9, 0, 240, 1], [3, 15, 30, 45, 3],
  [4, 9, 0, 95, 2], [4, 11, 30, 100, 2],
];
const SAMPLE: Session[] = BLOCKS.map(([d, h, m, len, task], i) => {
  const start_ms = new Date(2026, 10, 2 + d, h, m).getTime();
  return { id: i + 1, start_ms, end_ms: start_ms + len * MIN, open: 0, task_id: task };
});
const len = (xs: { start: number; end: number }[]) => xs.reduce((s, x) => s + x.end - x.start, 0);
const spansOf = (sessions: Session[], from: number) =>
  sessions.filter((s) => s.start_ms >= from && s.start_ms < from + 24 * HOUR).map((s) => ({ start: s.start_ms, end: s.end_ms, session: s, task: TASKS.get(s.task_id ?? -1) }));
const DAYS = Array.from({ length: 7 }, (_, i) => {
  const date = new Date(2026, 10, 2 + i);
  const from = date.getTime();
  const spans = spansOf(SAMPLE, from);
  // The PC on from half an hour before the first session to an hour after the last; a 15 min break after the first.
  const on = spans.length ? [{ start: spans[0].start - 30 * MIN, end: spans[spans.length - 1].end + HOUR }] : [];
  const breaks = spans.length ? [{ start: spans[0].end, end: spans[0].end + 15 * MIN }] : [];
  const extraMs = i === 2 ? 30 * MIN : 0; // Wednesday: goal met, then a 30 min stretch, made
  return { date, from, spans, ms: len(spans), future: i > TODAY, today: i === TODAY, rest: false, goalMs: GOAL, on, breaks, onMs: len(on), breakMs: len(breaks), extraMs };
});
const LAST_WEEK = 18 * HOUR + 35 * MIN;
const WEEK_END = DAYS[TODAY + 1].from; // the rest of the sample week hasn't happened yet

type View = "totals" | "timeline" | "tasks";

/** The app's edit card (components/history/SessionCard.tsx), without its database: it changes the sample week. */
function Card({ draft, isNew, onDraft, onSave, onDelete }: { draft: Draft; isNew: boolean; onDraft: (d: Draft | null) => void; onSave: () => void; onDelete: () => void }) {
  const task = TASKS.get(draft.task ?? -1);
  return (
    <form className="session-card" aria-label={isNew ? "New session" : "Edit session"} onSubmit={(e) => (e.preventDefault(), onSave())}>
      <div className="sc-head">
        <span className="sc-dot" aria-hidden="true" style={{ background: task && taskColor(task) }} />
        <b>{isNew ? "New session" : "Session"}</b>
        <span>{fmtTime(draft.start)} – {fmtTime(draft.end)}</span>
        <span className="sc-len">{fmtHM(draft.end - draft.start)}</span>
      </div>
      <div className="sc-fields">
        <select aria-label="Task" value={draft.task ?? ""} onChange={(e) => onDraft({ ...draft, task: e.target.value ? Number(e.target.value) : null })}>
          <option value="">Untagged</option>
          {[...TASKS.values()].map((t) => <option key={t.id} value={t.id}>{t.note ? `${t.name} · ${t.note}` : t.name}</option>)}
        </select>
      </div>
      <div className="sc-actions">
        {!isNew && <button type="button" className="link danger" onClick={onDelete}>Delete</button>}
        <button type="button" className="sc-btn" onClick={() => onDraft(null)}>Cancel</button>
        <button type="submit" className="sc-btn primary">{isNew ? "Add" : "Save"}</button>
      </div>
    </form>
  );
}

/** The app's own chart components, fed a sample week. The frame around them mirrors HistoryChart. */
export function Week() {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, margin: "0px 0px -25% 0px" });
  const [view, setView] = useState<View>("totals");
  const [picked, setPicked] = useState<number | null>(null);
  const [showTasks, setShowTasks] = useState(false);
  const [sessions, setSessions] = useState(SAMPLE);
  const [draft, setDraft] = useState<Draft | null>(null);
  // The timeline takes every touch while it can be edited, so on a phone it only shows: the page must scroll.
  const [canEdit] = useState(() => matchMedia("(pointer: fine)").matches);
  const active = picked ?? TODAY;
  const week = DAYS.map((d) => {
    const spans = spansOf(sessions, d.from);
    return { ...d, spans, ms: len(spans) };
  });
  const total = week.reduce((s, d) => s + d.ms, 0);
  const pct = Math.round(((total - LAST_WEEK) / LAST_WEEK) * 100);
  const closed = week.slice(0, TODAY);
  const kept = closed.filter((d) => d.ms >= GOAL).length;
  const day = week[active];
  const diff = active > 0 ? day.ms - week[active - 1].ms : 0;
  const finish = (change?: (all: Session[]) => Session[]) => {
    if (change) setSessions(change);
    setDraft(null);
  };
  const save = ({ id, start, end, task }: Draft) =>
    finish((all) => {
      const s: Session = { id: id ?? Math.max(...all.map((x) => x.id), SAMPLE.length) + 1, start_ms: start, end_ms: end, open: 0, task_id: task };
      return [...all.filter((x) => x.id !== id), s].sort((a, b) => a.start_ms - b.start_ms);
    });
  // Bars start flat and grow when the chart scrolls into view (the app's own height transition).
  const days = seen ? week : week.map((d) => ({ ...d, ms: 0, onMs: 0, breakMs: 0, spans: [], on: [], breaks: [] }));

  return (
    <section className="section wrap" id="week">
      <div className="week-layout">
        <Reveal className="week-copy">
          <p className="eyebrow">History</p>
          <h2 className="section-title">See how the week really went.</h2>
          <p className="section-lead">
            Every session is saved on your own computer. Open settings and the week is there: which days you kept
            your word, which you didn't, and when the work actually happened.
          </p>
          <ul className="ticks">
            <li>Daily totals against your goal</li>
            <li>A timeline of every session. Forgot to press play? Drag to fix it, or draw one in</li>
            <li>The week by task, or the timeline in task colours</li>
            <li>Time the PC was on against time you worked</li>
            <li>Your breaks, marked on the timeline</li>
            <li>Days you stretched past the goal</li>
            <li>This week compared with last week</li>
          </ul>
        </Reveal>
        <Reveal className="week-panel" delay={0.12}>
          <div ref={ref} className="history app-panel">
            <div className="section-heading">
              <h3>History</h3>
              <span className="week-range">{fmtDate(MONDAY, { month: "short", day: "numeric" })} – {fmtDate(DAYS[6].date, { month: "short", day: "numeric" })}</span>
            </div>
            <div className="week-stat">
              <div className="week-summary">
                <span className="stat-label">Total focused time</span>
                <span className="week-total">{fmtHM(total)}</span>
                <span className={`delta ${pct >= 0 ? "up" : "down"}`}>{pct >= 0 ? "▲" : "▼"} {Math.abs(pct)}%<span className="vs"> vs last week</span></span>
              </div>
              <div className="view-options">
                <Segmented name="week-view" label="Chart view" value={view} options={[{ id: "totals", label: "Totals" }, { id: "timeline", label: "Timeline" }, { id: "tasks", label: "Tasks" }]} onPick={(v) => (setView(v), setDraft(null))} />
                {/* Hidden, not removed, in the other views: the chart below must not jump. */}
                <label className="show-tasks" style={{ visibility: view === "timeline" ? undefined : "hidden" }}>
                  <input type="checkbox" checked={showTasks} onChange={(e) => setShowTasks(e.target.checked)} />
                  Show tasks
                </label>
              </div>
            </div>
            <div className="chart" data-view={view} onMouseLeave={() => setPicked(null)}>
              {view === "timeline" ? (
                <WeekTimeline days={days} active={active} onPick={setPicked} showTasks={showTasks}
                  edit={canEdit ? { draft, onDraft: (d) => d.start < WEEK_END && setDraft(d), tasks: TASKS } : undefined} />
              ) : view === "tasks" ? (
                <WeekTasks rows={taskRows(sessions, TASKS, DAYS[0].from, WEEK_END)} />
              ) : (
                <WeekBars days={days} goalMs={GOAL} active={active} onPick={setPicked} />
              )}
            </div>
            {draft && <Card draft={draft} isNew={draft.id === null} onDraft={setDraft} onSave={() => save(draft)} onDelete={() => finish((all) => all.filter((s) => s.id !== draft.id))} />}
            <div className="day-detail" aria-live="polite">
              <span className="day">
                <span className="dot" aria-hidden="true" style={{ background: day.ms >= GOAL ? "var(--green)" : "var(--red)" }} />
                {day.today ? "Today" : fmtDate(day.date, { weekday: "short", month: "short", day: "numeric" })}
              </span>
              <span className="num">{fmtHM(day.ms)}</span>
              {active > 0 && (
                <span className={`delta ${diff >= 0 ? "up" : "down"}`}>
                  {diff >= 0 ? "▲" : "▼"} {fmtHM(Math.abs(diff))}
                  <span className="vs"> vs {fmtDate(DAYS[active - 1].date, { weekday: "short" })}</span>
                </span>
              )}
            </div>
            {day.onMs > 0 && day.onMs >= day.ms && (
              <p className="usage">
                PC on {fmtHM(day.onMs)} · focused {fmtHM(day.ms)} ({Math.round((day.ms / day.onMs) * 100)}%)
                {day.breakMs > 0 && <> · breaks {fmtHM(day.breakMs)}</>}
              </p>
            )}
            {day.extraMs > 0 && (
              <p className="usage">
                Stretched {fmtHM(day.extraMs)} past the goal · {day.ms >= GOAL + day.extraMs ? "made it" : `${fmtHM(GOAL + day.extraMs - day.ms)} short`}
              </p>
            )}
            <p className="memo">{kept} of {closed.length} days kept · goal {fmtHM(GOAL)} a day</p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
