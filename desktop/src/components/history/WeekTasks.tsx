import { fmtHM } from "../../lib/format";
import type { TaskRow } from "../../lib/tasks";

/** The week by task: one bar per name in its colour, cut into its notes. Untagged comes last. */
function WeekTasks({ rows }: { rows: TaskRow[] }) {
  const max = Math.max(...rows.map((r) => r.ms));
  return (
    <div className="week-tasks">
      <ul>
        {rows.map((r) => {
          const cut = r.notes.length > 1 || r.notes[0].note !== "";
          return (
            <li key={r.color === null ? "" : r.name}>
              <div className="wt-head">
                <span className="wt-name" title={r.name}>{r.name}</span>
                {!cut && r.notes[0].done && <Done />}
                <span className="num">{fmtHM(r.ms)}</span>
              </div>
              <div className="wt-bar" aria-hidden="true" style={{ width: `${(r.ms / max) * 100}%` }}>
                {r.notes.map((n) => <span key={n.note} style={{ flexGrow: n.ms, background: r.color ?? undefined }} />)}
              </div>
              {cut && (
                <p className="wt-notes">
                  {r.notes.map((n) => <span key={n.note}>{n.note || "No note"}{n.done && <Done />} <b>{fmtHM(n.ms)}</b></span>)}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {!rows.some((r) => r.color !== null) && <p className="wt-empty">No task time this week. Hover the pill to add a task.</p>}
    </div>
  );
}

const Done = () => <span className="wt-done" role="img" aria-label="done">✓</span>;

export default WeekTasks;
