import { useRef, useState } from "react";
import { useInView } from "motion/react";
import { fmtHMM } from "@app/lib/format";
import { DEFAULT_SETTINGS } from "@app/lib/settings";
import { NAME_MAX, NOTE_MAX, TASK_COLORS, taskColor } from "@app/lib/tasks";
import "@app/windows/tasks/tasks.css";
import { DemoPill } from "../demo/DemoPill";
import { HOUR, MIN, useDemoTimer } from "../demo/useDemoTimer";
import { Reveal } from "../ui/Reveal";

type DemoTask = { id: number; name: string; note: string; color: number; ms: number; done: boolean };

const TASKS: DemoTask[] = [
  { id: 1, name: "Client site", note: "header fix", color: 0, ms: 72 * MIN, done: false },
  { id: 2, name: "Client site", note: "footer", color: 0, ms: 40 * MIN, done: false },
  { id: 3, name: "Email", note: "", color: 1, ms: 0, done: false },
  { id: 4, name: "Invoices", note: "", color: 3, ms: 20 * MIN, done: true },
];
const START = 2 * HOUR + 12 * MIN; // the tasks above, added up

/** The app's task tab (windows/tasks/TasksWindow.tsx) with its own CSS, on a live pill. Nothing is saved. */
function TaskDemo() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const { model, set } = useDemoTimer({ elapsedMs: START, running: true, pausedMs: 0 }, { active: inView });
  const [tasks, setTasks] = useState(TASKS);
  // The current task's time grows with the pill from `since`, so it stands still through a pause.
  const [current, setCurrent] = useState<{ id: number | null; since: number }>({ id: 1, since: START });
  const [adding, setAdding] = useState(false);

  const live = model.elapsedMs - current.since;
  const timeOf = (t: DemoTask) => t.ms + (t.id === current.id ? live : 0);
  const switchTo = (id: number | null) => {
    setTasks((ts) => ts.map((t) => (t.id === current.id ? { ...t, ms: t.ms + live } : t)));
    setCurrent({ id, since: model.elapsedMs });
  };
  const pick = (id: number) => {
    if (id !== current.id) switchTo(id);
    set((s) => ({ ...s, running: true, pausedMs: 0 })); // picking a task starts the timer, as in the app
  };
  const tick = (t: DemoTask) => {
    if (t.id === current.id) switchTo(null);
    setTasks((ts) => ts.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)));
  };
  const add = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = String(form.get("name")).trim();
    setAdding(false);
    if (!name) return;
    const same = tasks.find((t) => t.name.toLowerCase() === name.toLowerCase());
    const color = same?.color ?? Math.max(0, TASK_COLORS.findIndex((_, i) => !tasks.some((t) => t.color === i)));
    setTasks((ts) => [...ts, { id: Math.max(...ts.map((t) => t.id)) + 1, name, note: String(form.get("note")).trim(), color, ms: 0, done: false }]);
  };

  const open = tasks.filter((t) => !t.done);
  const done = tasks.filter((t) => t.done);
  const full = open.length >= DEFAULT_SETTINGS.maxTasks;
  const row = (t: DemoTask) => (
    <div key={t.id} className="t-row" data-current={t.id === current.id} data-done={t.done}>
      <button type="button" className="t-box" role="checkbox" aria-checked={t.done} aria-label={`Done: ${t.name}${t.note && `, ${t.note}`}`} disabled={t.done && full} onClick={() => tick(t)} />
      <span className="t-dot" style={{ background: taskColor(t) }} aria-hidden="true" />
      <button type="button" className="t-pick" disabled={t.done} onClick={() => pick(t.id)}>
        <span className="t-name">{t.name}{t.note && <i> · {t.note}</i>}</span>
      </button>
      {(timeOf(t) >= MIN || t.id === current.id) && <span className="t-time">{fmtHMM(timeOf(t))}</span>}
    </div>
  );

  return (
    <div ref={ref} className="task-demo">
      <div className="task-stack">
        <div className="tasks" data-theme="baseline" data-open="true" role="group" aria-label="Tasks">
          {open.map(row)}
          {adding ? (
            <form className="t-row t-edit" onSubmit={add} onKeyDown={(e) => e.key === "Escape" && setAdding(false)}>
              <input autoFocus name="name" aria-label="Task" placeholder="Task" maxLength={NAME_MAX} />
              <input name="note" aria-label="Note (optional)" placeholder="note" maxLength={NOTE_MAX} />
              <button type="submit" hidden />
            </form>
          ) : full ? (
            <div className="t-row t-hint">Tick one off to add another</div>
          ) : (
            <button type="button" className="t-row t-ghost" onClick={() => setAdding(true)}>+ Add a task</button>
          )}
          {done.length > 0 && <div className="t-sep">Done today</div>}
          {done.map(row)}
        </div>
        <DemoPill theme="baseline" model={model} />
      </div>
    </div>
  );
}

export function Tasks() {
  return (
    <section className="section wrap" id="tasks">
      <div className="week-layout">
        <Reveal className="week-copy">
          <p className="eyebrow">Tasks</p>
          <h2 className="section-title">Know what the hours went to.</h2>
          <p className="section-lead">
            Hover the pill and a small tab slides up. Pick what you're working on and its time counts too. Or
            don't: tasks are optional, and the timer works the same without them.
          </p>
          <ul className="ticks">
            <li>Switch tasks without stopping the clock</li>
            <li>Add a note to split one task into parts</li>
            <li>Tick it off, and it stays on today's list</li>
            <li>Four open at once, so the list stays short. Up to 16 if you need them</li>
          </ul>
          <p className="task-try">Try it: pick another task, or add your own.</p>
        </Reveal>
        <Reveal delay={0.12}>
          <TaskDemo />
        </Reveal>
      </div>
    </section>
  );
}
