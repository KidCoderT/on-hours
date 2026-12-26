// Fixed fake state for screenshots (scripts/shots). Only active in a plain browser with
// ?fixture=<state>; the Tauri app never reads this. The harness freezes Date.now, so
// everything here is relative to that frozen "now" and renders identically every run.
import type { Task } from "./db";
import type { Settings } from "./settings";
import { HOUR } from "./time";

const MIN = 60_000;

/** Pill states the harness captures. Elapsed is today's total; pausedMs is time since the last pause. */
export const PILL_STATES = {
  fresh: { elapsedMs: 0, running: false, pausedMs: 0 },
  "running-under": { elapsedMs: 1 * HOUR + 12 * MIN + 36_000, running: true, pausedMs: 0 },
  "running-near": { elapsedMs: 3 * HOUR + 41 * MIN + 5_000, running: true, pausedMs: 0 },
  "running-over": { elapsedMs: 4 * HOUR + 37 * MIN + 12_000, running: true, pausedMs: 0 },
  "running-stretch": { elapsedMs: 4 * HOUR + 12 * MIN + 3_000, running: true, pausedMs: 0, extraMs: 30 * MIN },
  "paused-met": { elapsedMs: 4 * HOUR + 37 * MIN + 12_000, running: false, pausedMs: 40 * MIN },
  "paused-stretch": { elapsedMs: 4 * HOUR + 12 * MIN + 3_000, running: false, pausedMs: 6 * MIN, extraMs: 30 * MIN },
  "paused-recent": { elapsedMs: 2 * HOUR + 5 * MIN + 44_000, running: false, pausedMs: 4 * MIN },
  "paused-nudge": { elapsedMs: 2 * HOUR + 5 * MIN + 44_000, running: false, pausedMs: 8 * MIN },
  "paused-long": { elapsedMs: 48 * MIN + 10_000, running: false, pausedMs: 25 * MIN },
  "paused-alarm": { elapsedMs: 48 * MIN + 10_000, running: false, pausedMs: 2 * HOUR + 50 * MIN },
  "on-break": { elapsedMs: 2 * HOUR + 5 * MIN + 44_000, running: false, pausedMs: 6 * MIN, breakLeftMs: 9 * MIN },
} as const;
export type PillState = keyof typeof PILL_STATES;

const params = new URLSearchParams(location.search);
const param = params.get("fixture");
export const fixture: (typeof PILL_STATES)[PillState] | null =
  param && param in PILL_STATES ? PILL_STATES[param as PillState] : param ? PILL_STATES["running-under"] : null;

/** Settings the harness pins through the URL: ?theme=<id>&button=0|1. Empty outside fixture mode. */
export const fixtureSettings: Partial<Settings> = fixture
  ? {
      ...(params.get("theme") && { pillTheme: params.get("theme")! }),
      ...(params.get("button") && { pillSettingsButton: params.get("button") !== "0" }),
    }
  : {};

/**
 * Two weeks of sessions ending at the frozen now (a Wednesday afternoon in the harness).
 * Deliberately uneven so the chart shows met, missed, and empty days.
 */
export function fixtureSessions(now: number) {
  const day = (daysAgo: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() - daysAgo);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const at = (daysAgo: number, h: number, m = 0) => day(daysAgo) + h * HOUR + m * MIN;
  // [daysAgo, startHour, startMin, lengthMin]
  const blocks: [number, number, number, number][] = [
    [9, 9, 0, 150], [9, 14, 0, 100],
    [8, 10, 30, 120], [8, 15, 0, 160],
    [7, 9, 15, 75],
    [6, 8, 0, 180], [6, 13, 30, 90], [6, 19, 0, 50],
    [5, 9, 0, 240], [5, 15, 30, 45],
    [3, 7, 45, 135], [3, 12, 0, 120], [3, 16, 0, 40],
    [2, 9, 30, 110], [2, 14, 0, 50],
    [1, 10, 0, 240], [1, 16, 0, 70],
    [0, 9, 0, 95], [0, 11, 30, 120],
  ];
  return blocks.map(([d, h, m, len], i) => ({ id: i + 1, task_id: [1, 2, 3, null, 4][i % 5], start_ms: at(d, h, m), end_ms: at(d, h, m) + len * MIN, open: 0 }));
}

/** The fixture sessions' tasks: two notes under one name, one ticked. */
export const fixtureTasks: Task[] = [
  { id: 1, name: "Client site", note: "header fix", color: 0, made_ms: 0, done_ms: 1 },
  { id: 2, name: "Client site", note: "footer", color: 0, made_ms: 0, done_ms: null },
  { id: 3, name: "On Hours", note: "", color: 1, made_ms: 0, done_ms: null },
  { id: 4, name: "Invoices", note: "", color: 3, made_ms: 0, done_ms: 1 },
];

/** PC-on stretches around each day's fixture sessions: on 30 min before the first, off 45 min after the last. */
export function fixtureAwake(now: number) {
  const byDay = new Map<number, { start_ms: number; end_ms: number }>();
  for (const s of fixtureSessions(now)) {
    const day = new Date(s.start_ms).setHours(0, 0, 0, 0);
    const d = byDay.get(day);
    byDay.set(day, { start_ms: Math.min(d?.start_ms ?? Infinity, s.start_ms - 30 * MIN), end_ms: Math.min(now, Math.max(d?.end_ms ?? 0, s.end_ms + 45 * MIN)) });
  }
  return [...byDay.values()];
}

/** A 15 min break straight after each day's first fixture session. */
export function fixtureBreaks(now: number) {
  const first = new Map<number, number>(); // day → end of its first session
  for (const s of fixtureSessions(now)) {
    const day = new Date(s.start_ms).setHours(0, 0, 0, 0);
    first.set(day, Math.min(first.get(day) ?? Infinity, s.end_ms));
  }
  return [...first.values()].map((end) => ({ start_ms: end, end_ms: end + 15 * MIN }));
}
