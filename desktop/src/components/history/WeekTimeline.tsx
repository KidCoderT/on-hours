import { useRef, useState } from "react";
import type { Task } from "../../lib/db";
import { fmtDate, fmtHM, fmtTime } from "../../lib/format";
import { taskColor } from "../../lib/tasks";
import { dragSpan, HOUR, SNAP_MS } from "../../lib/time";
import type { useWeekHistory } from "./useWeekHistory";

type Day = ReturnType<typeof useWeekHistory>["days"][number];
type Block = Day["spans"][number] & { draft?: boolean };
/** A session being changed (`id`) or drawn (`id` null), not saved yet. */
export type Draft = { id: number | null; start: number; end: number; task: number | null };
type Edit = { draft: Draft | null; onDraft: (d: Draft) => void; tasks: Map<number, Task> };
/** One edge follows the mouse, the other is `fixed`; [min, max] is the free time around it. */
type Drag = { col: number; base: Draft; fixed: number; min: number; max: number };
/** This close to a session's top or bottom (px) grabs that edge. */
const GRAB_PX = 6;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

type Props = { days: Day[]; active: number; onPick: (i: number) => void; showTasks?: boolean; edit?: Edit };

type Kind = "work" | "break" | "on";
const TIP: Record<Kind, string> = { work: "", break: "Break ", on: "PC on " };

/**
 * Calendar-style week: each session drawn at the hours it happened, day totals underneath.
 * `showTasks`: each session in its task's colour, untagged ones grey, and the hover names the task.
 * `edit`: click a session to pick it, drag its top or bottom to change it, drag over free time to draw
 * a new one. That only makes a draft: SessionCard saves it. By keyboard, "Edit sessions" does the same.
 * Behind the sessions: when the PC was on (a pale band) and planned breaks (hatched).
 */
function WeekTimeline({ days, active, onPick, showTasks = false, edit }: Props) {
  // Vertical range in hours after day start: fit the week's sessions, at least 6h, on even hours.
  const hours = days.flatMap((d) => [...d.spans, ...d.on, ...d.breaks].flatMap((s) => [(s.start - d.from) / HOUR, (s.end - d.from) / HOUR]));
  // Editing: half an hour or more free at both ends, to drag the first and last session into.
  const room = edit ? 0.5 : 0;
  let lo = hours.length ? Math.max(0, Math.floor(Math.min(...hours) - room)) : 8;
  let hi = hours.length ? Math.min(24, Math.ceil(Math.max(...hours) + room)) : 18;
  lo -= lo % 2;
  hi = Math.min(24, Math.max(hi + (hi % 2), lo + 6));
  const y = (h: number) => `${((h - lo) / (hi - lo)) * 100}%`;
  // Keep full-day ranges legible while showing two-hour marks for typical days.
  const step = hi - lo > 16 ? 4 : 2;
  if ((hi - lo) % step) hi < 24 ? (hi += 2) : (lo -= 2);
  const ticks = Array.from({ length: (hi - lo) / step + 1 }, (_, i) => lo + i * step);

  // Hover cursor: which column and how far down (0–1) the mouse is.
  const [cursor, setCursor] = useState<{ col: number; fy: number } | null>(null);
  const [grab, setGrab] = useState(false); // over an edge that can be dragged
  const drag = useRef<Drag | null>(null);
  const draft = edit?.draft ?? null;
  const dayEnd = (d: Day) => d.from + 24 * HOUR;

  /** The day's sessions as they'd be with the draft saved. */
  const blocks = (d: Day): Block[] => {
    if (!draft) return d.spans;
    const rest = d.spans.filter((s) => s.session?.id !== draft.id);
    const start = Math.max(draft.start, d.from);
    const end = Math.min(draft.end, dayEnd(d));
    return end > start ? [...rest, { start, end, task: edit!.tasks.get(draft.task ?? -1), draft: true }] : rest;
  };

  /** Where the mouse is: the column (`keep`: the one a drag began in), how far down, and that time. */
  const locate = (e: React.PointerEvent<HTMLDivElement>, keep?: number) => {
    const r = e.currentTarget.getBoundingClientRect();
    const fy = clamp01((e.clientY - r.top) / r.height);
    const col = keep ?? Math.min(days.length - 1, Math.floor(clamp01((e.clientX - r.left) / r.width) * days.length));
    return { col, fy, d: days[col], t: timeAt(col, fy), near: (GRAB_PX / r.height) * (hi - lo) * HOUR };
  };
  const timeAt = (col: number, fy: number) => days[col].from + (lo + fy * (hi - lo)) * HOUR;

  /** The session under the mouse, and the edge close enough to drag, if any. Not one cut off by midnight. */
  const under = ({ d, t, near }: ReturnType<typeof locate>) => {
    const s = blocks(d).find((s) => t >= s.start && t < s.end);
    const reach = s ? Math.min(near, (s.end - s.start) / 3) : 0;
    const edge = !s || s.session?.open ? null
      : t - s.start < reach && s.start > d.from ? "start"
      : s.end - t < reach && s.end < dayEnd(d) ? "end"
      : null;
    return { s, edge };
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = drag.current;
    const at = locate(e, g?.col);
    setCursor({ col: at.col, fy: at.fy });
    if (!edit) return;
    if (!g) return setGrab(under(at).edge !== null);
    const span = dragSpan(at.t, g.fixed, g.min, g.max);
    if (span) edit.onDraft({ ...g.base, ...span });
  };

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const at = locate(e);
    const { d, t, col } = at;
    if (!edit || e.button !== 0 || t > Date.now()) return;
    const { s, edge } = under(at);
    if (s?.session?.open) return; // the running one is the timer's
    const base: Draft = !s ? { id: null, start: t, end: t, task: null }
      : s.draft ? draft!
      : { id: s.session!.id, start: s.session!.start_ms, end: s.session!.end_ms, task: s.session!.task_id ?? null };
    if (s) edit.onDraft(base);
    if (s && !edge) return;
    // The free time around it: up to the sessions either side, within the day, never the future.
    const others = d.spans.filter((o) => o.session?.id !== base.id);
    const min = Math.max(d.from, ...others.filter((o) => o.end <= t).map((o) => o.end));
    const max = Math.min(dayEnd(d), Date.now(), ...others.filter((o) => o.start >= t).map((o) => o.start));
    const fixed = edge === "start" ? base.end : edge === "end" ? base.start : Math.min(max, Math.max(min, Math.round(t / SNAP_MS) * SNAP_MS));
    drag.current = { col, base, fixed, min, max };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onUp = () => void (drag.current = null);

  const hoverAt = cursor && timeAt(cursor.col, cursor.fy);
  // What's under the mouse: a session first (the one being dragged, whatever it's over), then a break, then PC-on time.
  const col = cursor && days[cursor.col];
  const hit = col
    ? ([["work", blocks(col)], ["break", col.breaks], ["on", col.on]] as const)
        .map(([kind, spans]) => ({ kind: kind as Kind, span: spans.find((s: Block) => (drag.current && draft ? s.draft : hoverAt! >= s.start && hoverAt! < s.end)) }))
        .find((h) => h.span)
    : undefined;
  const hitTask = showTasks ? hit?.span?.task : undefined;
  const place = (d: Day, s: { start: number; end: number }) => ({
    top: y((s.start - d.from) / HOUR),
    height: `max(2px, calc(${y((s.end - d.from) / HOUR)} - ${y((s.start - d.from) / HOUR)}))`,
  });

  return (
    <>
      <div className="plot timeline" data-tasks={showTasks} data-edit={!!edit} data-grab={grab}
        onPointerMove={onMove} onPointerLeave={() => !drag.current && setCursor(null)} onPointerDown={onDown} onPointerUp={onUp} onPointerCancel={onUp}>
        {ticks.map((t) => (
          <div key={t} className="grid" style={{ top: y(t) }}>
            <span>{fmtTime(days[0].from + t * HOUR)}</span>
          </div>
        ))}
        <div className="cols">
          {days.map((d, i) => (
            <button
              type="button"
              key={i}
              className="col"
              data-active={i === active}
              data-met={d.ms >= d.goalMs}
              disabled={d.future}
              onMouseEnter={() => onPick(i)}
              onFocus={() => onPick(i)}
              aria-label={`${fmtDate(d.date, { weekday: "long", month: "short", day: "numeric" })}: ${d.spans.length} sessions, ${fmtHM(d.ms)}${d.onMs ? `, PC on ${fmtHM(d.onMs)}` : ""}`}
            >
              {d.on.map((s) => <span key={`on${s.start}`} className="on-band" style={place(d, s)} />)}
              {d.breaks.map((s) => <span key={`br${s.start}`} className="break-block" data-hit={s === hit?.span} style={place(d, s)} />)}
              {blocks(d).map((s) => <span key={s.draft ? "draft" : s.start} className="block" data-draft={s.draft} data-hit={hit?.kind === "work" && s.start === hit.span!.start} style={{ ...place(d, s), ...(showTasks && s.task && { background: taskColor(s.task) }) }} />)}
            </button>
          ))}
        </div>
        {cursor && (
          <div className="cursor" style={{ top: `${cursor.fy * 100}%` }} aria-hidden="true">
            <span className="cursor-time">{fmtTime(hoverAt!)}</span>
            {hit && (
              <span className="cursor-tip" data-edge={cursor.col < 2 ? "left" : cursor.col > 4 ? "right" : undefined} style={{ left: `${((cursor.col + 0.5) / days.length) * 100}%` }}>
                {TIP[hit.kind]}{fmtHM(hit.span!.end - hit.span!.start)} · {fmtTime(hit.span!.start)}–{fmtTime(hit.span!.end)}{hitTask && ` · ${hitTask.name}${hitTask.note && ` · ${hitTask.note}`}`}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="xlabels" aria-hidden="true">
        {days.map((d, i) => (
          <span key={i} data-today={d.today} data-future={d.future}>
            {fmtDate(d.date, { weekday: "short" })}
          </span>
        ))}
      </div>
      <div className="xlabels totals" aria-hidden="true">
        {days.map((d, i) => (
          <span key={i} data-future={d.future}>{d.future ? "" : d.ms ? fmtHM(d.ms) : "–"}</span>
        ))}
      </div>
      <Legend tasks={showTasks} hint={edit && "Click or drag to edit"} />
    </>
  );
}

/** Both views draw the same three things in the same colours. */
export const Legend = ({ tasks = false, hint }: { tasks?: boolean; hint?: string }) => (
  <div className="legend" aria-hidden="true">
    <span><i className="block" data-tasks={tasks} />{tasks ? "Untagged" : "Focused"}</span>
    <span><i className="break-block" />Break</span>
    <span><i className="on-band" />PC on</span>
    {hint && <span className="legend-hint">{hint}</span>}
  </div>
);

export default WeekTimeline;
