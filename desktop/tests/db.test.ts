// Run: bun test   (checks the migration SQL and the day/trim math without Tauri)
import { Database } from "bun:sqlite";
import { readdirSync } from "node:fs";
import { expect, test } from "bun:test";
import { setSessionTask, addTask, allSessions, allTasks, deleteTask, editTask, startSession, switchTask, taskMsBetween, tasksFor, tickTask, untickTask, type Task, addSession, deleteSession, editSession, setDayGoal, goalsBetween, extrasBetween, addExtra, clearExtra, endBreak, extraFor, markAwake, MIN_SESSION_MS, pauseSession, recoverOpenSession, reopenSession, STALE_MS, startBreak, touchOpen, type Session } from "../src/lib/db";
import { DEFAULT_SETTINGS, parseSettings } from "../src/lib/settings";
import { awayStep } from "../src/lib/away";
import { sessionsCsv } from "../src/lib/format";
import { taskRows } from "../src/lib/tasks";
import { atWorkDay, overlapsAny, awayAction, dayRange, holdMs, nagMs, pauseLevel, stretchAdd, dragSpan, SNAP_MS, ROLLOVER_QUIET_MS, trimmedTotal, weekStartOf, workDayOf } from "../src/lib/time";

const H = 3_600_000;
const s = (start: number, end: number): Session => ({ id: 0, start_ms: start, end_ms: end, open: 0 });

test("migration creates tables, defaults, and allows only one open session", async () => {
  const db = new Database(":memory:");
  // Apply every migration file in order (0001, 0002, …), like the app does on startup.
  const dir = new URL("../src-tauri/migrations/", import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(await Bun.file(new URL(f, dir)).text());
  }
  expect(db.query("SELECT value FROM settings WHERE key = 'week_start'").get()).toEqual({ value: "1" });
  expect(db.query("SELECT value FROM settings WHERE key = 'show_in_recordings'").get()).toEqual({ value: "1" });
  expect(db.query("SELECT value FROM settings WHERE key = 'daily_goal_min'").get()).toEqual({ value: "240" });
  db.run("INSERT INTO sessions (start_ms, end_ms) VALUES (1, 1)");
  expect(() => db.run("INSERT INTO sessions (start_ms, end_ms) VALUES (2, 2)")).toThrow();
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (3, 4, 0)"); // closed ones are fine
});

test("sessions crossing the day boundary are trimmed to each day", () => {
  const mon = dayRange(new Date(2026, 10, 2), "00:00");
  const tue = dayRange(new Date(2026, 10, 3), "00:00");
  const lateNight = s(mon.to - 1 * H, mon.to + 2 * H); // 23:00 → 02:00
  expect(trimmedTotal([lateNight], mon.from, mon.to)).toBe(1 * H);
  expect(trimmedTotal([lateNight], tue.from, tue.to)).toBe(2 * H);
  expect(trimmedTotal([s(0, 1)], mon.from, mon.to)).toBe(0); // outside → 0, never negative
});

test("day start shifts which day a moment belongs to", () => {
  const twoAm = new Date(2026, 10, 3, 2, 0);
  expect(workDayOf(twoAm, "04:00").getDate()).toBe(2); // before 04:00 → still Monday
  expect(workDayOf(twoAm, "00:00").getDate()).toBe(3);
  const r = dayRange(new Date(2026, 10, 2), "04:00");
  expect(r.to - r.from).toBe(24 * H);
  expect(new Date(r.from).getHours()).toBe(4);
});

test("week start picks the first day of the week", () => {
  const wed = new Date(2026, 10, 4); // Wed 4 Nov 2026
  expect(weekStartOf(wed, 1).getDate()).toBe(2); // Monday
  expect(weekStartOf(wed, 0).getDate()).toBe(1); // Sunday
  expect(weekStartOf(wed, 3).getDate()).toBe(4); // Wednesday itself
  expect(weekStartOf(wed, 6).getDate()).toBe(31); // Saturday 31 Oct
});

/* ---------- migrations + settings ---------- */

const migrationsDir = new URL("../src-tauri/migrations/", import.meta.url);
const migrationFiles = () => readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
const migrate = async (db: Database, files: string[]) => {
  for (const f of files) db.exec(await Bun.file(new URL(f, migrationsDir)).text());
};
const rowsOf = (db: Database) =>
  Object.fromEntries((db.query("SELECT key, value FROM settings").all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
// Same statement as setSetting in src/lib/db.ts.
const UPSERT = "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value";

test("a fresh database parses to exactly the app defaults", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  expect(parseSettings(rowsOf(db))).toEqual(DEFAULT_SETTINGS);
});

test("upgrading keeps the user's settings and sessions, and adds the pill settings", async () => {
  const db = new Database(":memory:");
  const files = migrationFiles();
  await migrate(db, files.filter((f) => f < "0004"));
  db.run(UPSERT, ["daily_goal_min", "90"]);
  db.run(UPSERT, ["day_start", "04:00"]);
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (10, 20, 0)");
  await migrate(db, files.filter((f) => f >= "0004"));
  const s = parseSettings(rowsOf(db));
  expect(s.dailyGoalMs).toBe(90 * 60_000);
  expect(s.dayStart).toBe("04:00");
  expect(s.pillTheme).toBe("baseline");
  expect(s.pillSettingsButton).toBe(true);
  expect(s.longPauseMs).toBe(20 * 60_000);
  expect(db.query("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 1 });
});

test("saving a setting creates its row when an old database lacks it", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles().filter((f) => f < "0004"));
  db.run(UPSERT, ["pill_theme", "ledger"]);
  db.run(UPSERT, ["pill_theme", "instrument"]);
  expect(parseSettings(rowsOf(db)).pillTheme).toBe("instrument");
});

test("malformed settings rows fall back to defaults instead of breaking the timer", () => {
  const s = parseSettings({
    daily_goal_min: "abc",
    day_start: "25:99",
    week_start: "9",
    long_pause_min: "1.5",
    pill_theme: "  ",
  });
  expect(s).toEqual(DEFAULT_SETTINGS);
  expect(parseSettings({ daily_goal_min: "", long_pause_min: "100000" })).toEqual(DEFAULT_SETTINGS);
  expect(parseSettings({}).dayStart).toBe("00:00"); // a missing row can't reach dayStart.split()
  expect(parseSettings({ day_start: "07:30", long_pause_min: "45", pill_settings_button: "0" })).toMatchObject({
    dayStart: "07:30",
    longPauseMs: 45 * 60_000,
    pillSettingsButton: false,
  });
});

/* ---------- hold time ---------- */

test("hold time: today's pause survives a restart; a new day or fresh install starts quiet", () => {
  const day = new Date(2026, 10, 4).getTime(); // work-day starts at 00:00
  const now = day + 9 * H;
  const launchedNow = now - 60_000; // app opened a minute ago
  // Paused at 08:30 today, app restarted at 08:59: still 30 minutes (the pause comes from the DB).
  expect(holdMs(now, day + 8.5 * H, day, launchedNow)).toBe(0.5 * H);
  // Morning launch after yesterday's last session: counts from launch, not from midnight.
  expect(holdMs(now, day - 4 * H, day, launchedNow)).toBe(60_000);
  // Fresh install, nothing ever logged: same.
  expect(holdMs(now, null, day, launchedNow)).toBe(60_000);
  // App left open overnight: counts from the day start, not from yesterday's pause.
  expect(holdMs(now, day - 4 * H, day, day - 10 * H)).toBe(9 * H);
  // A pause stamped after now (clock moved back) never goes negative.
  expect(holdMs(now, now + H, day, launchedNow)).toBe(0);
});

/* ---------- session writes ---------- */

// The app's DB functions, run against bun:sqlite instead of the Tauri plugin.
const conn = (db: Database) => ({
  execute: async (sql: string, args: unknown[] = []) => ({ rowsAffected: db.query(sql).run(...(args as number[])).changes, lastInsertId: 0 }),
});
const only = (db: Database) => db.query("SELECT start_ms, end_ms, open FROM sessions").get();

test("sleeping with the timer on never counts: the session closes at its last heartbeat", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  const c = conn(db) as never;
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (0, 0, 1)");
  expect(await touchOpen(30_000, false, c)).toBe(true); // a normal heartbeat
  expect(only(db)).toEqual({ start_ms: 0, end_ms: 30_000, open: 1 });
  // Woken 8h later: the heartbeat (or a pause) finds it stale and closes it at 30s.
  expect(await touchOpen(8 * H, false, c)).toBe(false);
  expect(only(db)).toEqual({ start_ms: 0, end_ms: 30_000, open: 0 });

  db.run("DELETE FROM sessions");
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (0, 0, 1)");
  expect(await touchOpen(8 * H, true, c)).toBe(false); // pausing right after wake
  expect(only(db)).toEqual({ start_ms: 0, end_ms: 0, open: 0 });

  db.run("DELETE FROM sessions");
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (0, 0, 1)");
  expect(await touchOpen(STALE_MS - 1, true, c)).toBe(true); // an ordinary pause
  expect(only(db)).toEqual({ start_ms: 0, end_ms: STALE_MS - 1, open: 0 });
});

test("pausing a misclick (under 5s) drops it; real sessions are kept", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  const c = conn(db) as never;
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (0, 60000, 0)"); // earlier, closed
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (100000, 100000, 1)");
  expect(await pauseSession(100000 + MIN_SESSION_MS - 1, c)).toBe(true);
  expect(db.query("SELECT start_ms FROM sessions").all()).toEqual([{ start_ms: 0 }]);
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (200000, 200000, 1)");
  await pauseSession(200000 + MIN_SESSION_MS, c);
  expect(db.query("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 2 });
});

test("a session resumed after a quick restart keeps running past its first heartbeat", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  const c = { ...conn(db), select: async (sql: string) => db.query(sql).all() } as never;
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (0, 0, 1)");
  const relaunch = 100_000; // 100s after the last heartbeat: under STALE_MS, so it resumes
  expect(await recoverOpenSession(relaunch, c)).not.toBeNull();
  expect(await touchOpen(relaunch + 30_000, false, c)).toBe(true); // the first heartbeat after it
  expect(only(db)).toEqual({ start_ms: 0, end_ms: relaunch + 30_000, open: 1 });
});

test("pause stages: short, nudge at 5 min, long at the setting, alarm at 1.5 times it", () => {
  const M = 60_000;
  const s = { nudgeMs: 5 * M, longPauseMs: 20 * M, alarmFactor: 1.5 };
  const p = { running: false, done: false, pausedMs: 0, onBreak: false, sinceBreakMs: null };
  const at = (min: number, done = false) => pauseLevel({ ...p, done, pausedMs: min * M }, s);
  expect(pauseLevel({ ...p, running: true }, s)).toBe("none");
  expect([at(0), at(4.9), at(5), at(19.9), at(20), at(29.9), at(30)]).toEqual(["short", "short", "nudge", "nudge", "long", "long", "alarm"]);
  expect(pauseLevel({ ...p, pausedMs: 39 * M }, { ...s, alarmFactor: 2 })).toBe("long"); // "Alarm after" moves it
  expect(at(90, true)).toBe("short"); // goal met: nothing nags
  // Long pause set to the 5 min minimum: nudge never shows, long and alarm still come in order.
  const tight = { nudgeMs: 5 * M, longPauseMs: 5 * M, alarmFactor: 2 };
  expect(pauseLevel({ ...p, pausedMs: 5 * M }, tight)).toBe("long");
  expect(pauseLevel({ ...p, pausedMs: 10 * M }, tight)).toBe("alarm");
  // A break never nags, goal met or not. After it the stages restart from its end, at nudge.
  expect(pauseLevel({ ...p, pausedMs: 90 * M, onBreak: true }, s)).toBe("break");
  expect(pauseLevel({ ...p, pausedMs: 46 * M, sinceBreakMs: 1 * M }, s)).toBe("nudge"); // 45 min break, 1 min over
  expect(pauseLevel({ ...p, pausedMs: 66 * M, sinceBreakMs: 21 * M }, s)).toBe("long");
  expect(pauseLevel({ ...p, pausedMs: 66 * M, sinceBreakMs: 21 * M, done: true }, s)).toBe("short");
  // A nudge_min row (a future setting) is read; nonsense falls back to 5.
  expect(parseSettings({ nudge_min: "8" }).nudgeMs).toBe(8 * M);
  expect(parseSettings({ nudge_min: "0" }).nudgeMs).toBe(5 * M);
  expect(parseSettings({ alarm_factor: "2.5" }).alarmFactor).toBe(2.5);
  expect(["1", "9", "x", ""].map((v) => parseSettings({ alarm_factor: v }).alarmFactor)).toEqual([1.5, 1.5, 1.5, 1.5]);
});

test("breaks: a new one ends the running one, ending early stamps now, ending none does nothing", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  const c = conn(db);
  const M = 60_000;
  await startBreak(0, 15 * M, c);
  await startBreak(5 * M, 30 * M, c); // picked 30 min while on the 15: the first one ends at 5
  await endBreak(20 * M, c); // back early
  await endBreak(60 * M, c); // nothing running
  expect(db.query("SELECT start_ms, end_ms FROM breaks ORDER BY id").all()).toEqual([
    { start_ms: 0, end_ms: 5 * M },
    { start_ms: 5 * M, end_ms: 20 * M },
  ]);
});

test("PC on: heartbeats extend one stretch; a sleep, shutdown or clock change starts another", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  const c = conn(db);
  for (const t of [0, 30_000, 60_000]) await markAwake(t, c);
  await markAwake(60_000 + STALE_MS, c); // slept 2 min: new stretch
  await markAwake(60_000 + STALE_MS + 30_000, c);
  await markAwake(10_000, c); // clock set back: never stretch backwards
  expect(db.query("SELECT start_ms, end_ms FROM awake ORDER BY id").all()).toEqual([
    { start_ms: 0, end_ms: 60_000 },
    { start_ms: 60_000 + STALE_MS, end_ms: 90_000 + STALE_MS },
    { start_ms: 10_000, end_ms: 10_000 },
  ]);
});

test("away: a lock pauses; idle checks in, then pauses later; 0 turns either stage off", () => {
  const M = 60_000;
  const s = { checkInMs: 10 * M, pauseAfterMs: 20 * M };
  const at = (min: number, settings = s) => awayAction({ idleMs: min * M, locked: false }, settings);
  expect(awayAction({ idleMs: 0, locked: true }, s)).toBe("lock");
  expect(awayAction({ idleMs: 0, locked: true }, { checkInMs: 0, pauseAfterMs: 0 })).toBe("lock");
  expect([at(9.9), at(10), at(19.9), at(20), at(90)]).toEqual([null, "check", "check", "pause", "pause"]);
  expect(at(30, { checkInMs: 0, pauseAfterMs: 20 * M })).toBe("pause"); // no check-in, still pauses
  expect(at(30, { checkInMs: 10 * M, pauseAfterMs: 0 })).toBe("check"); // never pauses, keeps asking
  expect(at(99, { checkInMs: 0, pauseAfterMs: 0 })).toBe(null);
  expect(parseSettings({})).toMatchObject({ checkInMs: 10 * M, pauseAfterMs: 20 * M });
  expect(parseSettings({ check_in_min: "0", pause_after_min: "0" })).toMatchObject({ checkInMs: 0, pauseAfterMs: 0 });
  expect(parseSettings({ check_in_min: "15", pause_after_min: "45" })).toMatchObject({ checkInMs: 15 * M, pauseAfterMs: 45 * M });
  // Out of range or not whole minutes: the default.
  expect(["1", "61", "2.5", "x"].map((v) => parseSettings({ check_in_min: v }).checkInMs)).toEqual([10 * M, 10 * M, 10 * M, 10 * M]);
  expect(["4", "121", "x"].map((v) => parseSettings({ pause_after_min: v }).pauseAfterMs)).toEqual([20 * M, 20 * M, 20 * M]);
});

test("away, then \"it was work\": the session reopens at now, but only if nothing happened since", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  const c = conn(db);
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (0, 600000, 0)"); // closed by an away-pause at 10 min
  expect(await reopenSession(1, 600_000, 1_500_000, c)).toBe(true);
  expect(only(db)).toEqual({ start_ms: 0, end_ms: 1_500_000, open: 1 }); // fresh for the first heartbeat
  expect(await reopenSession(1, 600_000, 1_600_000, c)).toBe(false); // asked twice: no-op
  db.run("UPDATE sessions SET open = 0");
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (1700000, 1700000, 1)"); // pressed play before answering
  expect(await reopenSession(1, 1_500_000, 1_800_000, c)).toBe(false);
});

test("a stretch adds to one day's goal only, and adds up when said yes again", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  const c = { ...conn(db), select: async (sql: string, args: unknown[] = []) => db.query(sql).all(...(args as number[])) } as never;
  const mon = dayRange(new Date(2026, 10, 2), "00:00").from;
  const tue = dayRange(new Date(2026, 10, 3), "00:00").from;
  expect(await extraFor(mon, c)).toBe(0);
  await addExtra(mon, 30 * 60_000, c);
  await addExtra(mon, 30 * 60_000, c); // met the stretch, said yes again
  expect(await extraFor(mon, c)).toBe(60 * 60_000);
  expect(await extraFor(tue, c)).toBe(0); // the next day starts from the plain goal
  await addExtra(tue, 30 * 60_000, c);
  await clearExtra(mon, c); // the goal changed: only that day's stretch goes
  expect([await extraFor(mon, c), await extraFor(tue, c)]).toEqual([0, 30 * 60_000]);
});

test("moving 'day start' keeps each past day's goal and stretch", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  const c = { ...conn(db), select: async (sql: string, args: unknown[] = []) => db.query(sql).all(...(args as number[])) } as never;
  const mon = new Date(2026, 10, 2);
  const tue = new Date(2026, 10, 3);
  await setDayGoal(dayRange(mon, "00:00").from, 2 * H, c); // written with day start 00:00
  await addExtra(dayRange(mon, "00:00").from, 30 * 60_000, c);
  // Day start is now 04:00: the week is read with the new day ranges.
  const week = { from: dayRange(mon, "04:00").from, to: dayRange(tue, "04:00").to };
  expect((await goalsBetween(week.from, week.to, c)).get(+mon)).toBe(2 * H);
  expect((await extrasBetween(week.from, week.to, c)).get(+mon)).toBe(30 * 60_000);
  expect(await extraFor(dayRange(mon, "04:00").from, c)).toBe(30 * 60_000); // the pill finds today's stretch too
  // Today's goal written again under the new start replaces the old row, not beside it.
  await setDayGoal(dayRange(mon, "04:00").from, 3 * H, c);
  expect((await goalsBetween(week.from, week.to, c)).get(+mon)).toBe(3 * H);
  expect(db.query("SELECT COUNT(*) AS n FROM day_goal").get()).toEqual({ n: 1 });
  expect((await goalsBetween(week.from, week.to, c)).has(+tue)).toBe(false); // other days: none recorded
});

test("\"Stretch by\": 30 min by default, 0 turns the question off, out of range falls back", () => {
  const M = 60_000;
  expect(parseSettings({}).stretchMs).toBe(30 * M);
  expect(parseSettings({ stretch_min: "0" }).stretchMs).toBe(0);
  expect(parseSettings({ stretch_min: "45" }).stretchMs).toBe(45 * M);
  expect(["4", "121", "2.5", "x"].map((v) => parseSettings({ stretch_min: v }).stretchMs)).toEqual([30 * M, 30 * M, 30 * M, 30 * M]);
});

test("nag clock: a return to the PC or a new day starts the stages over; the pause itself is untouched", () => {
  const day = new Date(2026, 10, 4).getTime();
  const now = day + 9 * H;
  expect(nagMs(now, H, null, day)).toBe(H); // a plain pause
  expect(nagMs(now, H, now - 60_000, day)).toBe(60_000); // back a minute ago: judged from the return
  expect(nagMs(now, H, now - 2 * H, day)).toBe(H); // a return before the pause changes nothing
  // App open across the day start, no pause yet today: quiet for the first half hour.
  expect(nagMs(day + 20 * 60_000, 20 * 60_000, null, day)).toBe(0);
  expect(nagMs(day + 9 * H, 9 * H, null, day)).toBe(9 * H - ROLLOVER_QUIET_MS);
  expect(nagMs(day + 9 * H, 9 * H, day + 8.9 * H, day)).toBeCloseTo(0.1 * H); // back this morning: from then
});

test("pause stages: quiet days never nag, and nobody at the PC holds the alarm at long", () => {
  const M = 60_000;
  const s = { nudgeMs: 5 * M, longPauseMs: 20 * M, alarmFactor: 1.5 };
  const p = { running: false, done: false, pausedMs: 90 * M, onBreak: false, sinceBreakMs: null };
  expect(pauseLevel(p, s)).toBe("alarm");
  expect(pauseLevel({ ...p, away: true }, s)).toBe("long");
  expect(pauseLevel({ ...p, away: true, pausedMs: 21 * M }, s)).toBe("long");
  expect(pauseLevel({ ...p, away: true, pausedMs: 6 * M }, s)).toBe("nudge");
});

test("rest days and quiet-until parse; junk is dropped", () => {
  expect(parseSettings({}).restDays).toEqual([]);
  expect(parseSettings({ rest_days: "6,0,6, 3,x,9," }).restDays).toEqual([0, 3, 6]);
  expect(parseSettings({ quiet_until: "1764000000000" }).quietUntil).toBe(1764000000000);
  expect(parseSettings({ quiet_until: "-5" }).quietUntil).toBe(0);
  expect(parseSettings({ quiet_until: "soon" }).quietUntil).toBe(0);
});

test("push more: 30 past the target, or 30 past now once beyond it", () => {
  const M = 60_000;
  expect(stretchAdd(240 * M, 240 * M, 30 * M)).toBe(30 * M); // the moment the goal is met
  expect(stretchAdd(250 * M, 240 * M, 30 * M)).toBe(40 * M); // 10 min past: target ends 30 min from now
  expect(stretchAdd(200 * M, 270 * M, 30 * M)).toBe(30 * M); // mid-stretch: 30 more on top
});

/* ---------- phase 2 ---------- */

test("away bubbles: the state machine the timer runs every 2s", () => {
  const M = 60_000;
  const set = { checkInMs: 10 * M, pauseAfterMs: 20 * M, longPauseMs: 15 * M };
  const now = 100 * M;
  const step = (p: Partial<Parameters<typeof awayStep>[0]>) => awayStep({ running: true, bubble: null, idleMs: 0, locked: false, now, ...p }, set);
  expect(step({}).fx).toEqual([]); // working, at the PC
  expect(step({ idleMs: 11 * M }).fx).toEqual([{ do: "check", from: now - 11 * M }]); // still there?
  expect(step({ idleMs: 11 * M, bubble: { kind: "check", shownAt: 0 } }).fx).toEqual([]); // asked once
  expect(step({ idleMs: 1000, bubble: { kind: "check", shownAt: 0 } }).fx).toEqual([{ do: "hide", how: "quiet" }]); // back: it counts
  expect(step({ idleMs: 21 * M }).fx).toEqual([{ do: "pause", at: now - 21 * M }]); // auto-pause at the last input
  expect(step({ locked: true, idleMs: 30_000 }).fx).toEqual([{ do: "pause", at: now - 30_000 }]); // locked: same
  // Paused with "Paused." up: back at the PC turns it into "Welcome back"; locked, it waits.
  const paused = { running: false, bubble: { kind: "paused" as const, shownAt: 0 } };
  expect(step({ ...paused, idleMs: 1000 }).fx).toEqual([{ do: "count" }]);
  expect(step({ ...paused, idleMs: 1000, locked: true }).fx).toEqual([]);
  expect(step({ ...paused, idleMs: 21 * M }).gone).toBe(true);
  // Unanswered: "Welcome back" is a No after a minute, the stretch offer fades.
  expect(step({ running: false, bubble: { kind: "count", shownAt: now - 61_000 } }).fx).toEqual([{ do: "hide", how: "drop" }]);
  expect(step({ bubble: { kind: "stretch", shownAt: now - 61_000 } }).fx).toEqual([{ do: "hide", how: "quiet" }]);
  // Paused and idle a while but under "Pause after": not away, the nagging is for exactly this.
  expect(step({ running: false, idleMs: 5 * M }).gone).toBe(false);
});

test("the alarm never finds an empty desk, whatever 'Pause after' is", () => {
  const M = 60_000;
  const s = { ...DEFAULT_SETTINGS, longPauseMs: 10 * M, alarmFactor: 1.25 };
  const level = (idleMs: number, pauseAfterMs: number) => {
    const { gone } = awayStep({ running: false, bubble: null, idleMs, locked: false, now: 100 * M }, { ...s, pauseAfterMs });
    return pauseLevel({ running: false, done: false, pausedMs: idleMs, onBreak: false, sinceBreakMs: null, away: gone }, s);
  };
  expect(level(16 * M, 20 * M)).toBe("long"); // alarm due at 12.5 min, "Pause after" at 20: idle since the long pause
  expect(level(3 * 60 * M, 0)).toBe("long"); // "Pause after" off: still not an alarm
  expect(level(9 * M, 0)).toBe("nudge"); // under a long pause idle: here, reading
});

test("hand edits: add, change and delete finished sessions; the running one is never touched", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  const c = conn(db) as never;
  db.run("INSERT INTO sessions (start_ms, end_ms, open) VALUES (1000, 1010, 1)");
  expect(await addSession(100, 200, null, c)).toBe(true);
  const id = (db.query("SELECT id FROM sessions WHERE open = 0").get() as { id: number }).id;
  await editSession(id, 120, 220, null, c);
  expect(db.query("SELECT start_ms, end_ms FROM sessions WHERE id = ?").get(id)).toEqual({ start_ms: 120, end_ms: 220 });
  const open = (db.query("SELECT id FROM sessions WHERE open = 1").get() as { id: number }).id;
  await editSession(open, 0, 5, null, c);
  await deleteSession(open, c);
  expect(only(db)).toEqual({ start_ms: 1000, end_ms: 1010, open: 1 }); // first row: the running one, as it was
  // Overlaps are refused by the database itself, whatever the editor's list says.
  expect(await addSession(150, 300, null, c)).toBe(false); // over the finished one
  expect(await addSession(1005, 1008, null, c)).toBe(false); // inside the running one's last heartbeat
  expect(await addSession(2000, 3000, null, c)).toBe(false); // after its heartbeat, but it runs to now
  expect(await addSession(220, 1000, null, c)).toBe(true); // touching both ends is fine
  expect(await editSession(id, 150, 400, null, c)).toBe(false); // moved over the one just added
  expect(await editSession(id, 110, 210, null, c)).toBe(true); // overlapping only its old self
  await deleteSession(id, c);
  expect(db.query("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 2 });
});

test("each day keeps the goal it was judged against", async () => {
  const db = new Database(":memory:");
  await migrate(db, migrationFiles());
  const c = conn(db) as never;
  const mon = dayRange(new Date(2026, 10, 2), "00:00").from;
  const tue = dayRange(new Date(2026, 10, 3), "00:00").from;
  await setDayGoal(mon, 240 * 60_000, c);
  await setDayGoal(tue, 240 * 60_000, c);
  await setDayGoal(tue, 180 * 60_000, c); // the goal changed that day: that day follows
  expect(db.query("SELECT day_ms, goal_ms FROM day_goal ORDER BY day_ms").all()).toEqual([{ day_ms: mon, goal_ms: 240 * 60_000 }, { day_ms: tue, goal_ms: 180 * 60_000 }]);
});

test("hand-edited times land on the work-day; overlaps are caught", () => {
  const mon = new Date(2026, 10, 2);
  expect(atWorkDay(mon, "09:30", "00:00")).toBe(new Date(2026, 10, 2, 9, 30).getTime());
  expect(atWorkDay(mon, "02:30", "04:00")).toBe(new Date(2026, 10, 3, 2, 30).getTime()); // the night after
  expect(atWorkDay(mon, "04:00", "04:00")).toBe(new Date(2026, 10, 2, 4, 0).getTime());
  const spans = [{ id: 1, start_ms: 100, end_ms: 200 }];
  expect(overlapsAny(spans, 150, 250)).toBe(true);
  expect(overlapsAny(spans, 200, 300)).toBe(false); // touching is fine
  expect(overlapsAny(spans, 150, 250, 1)).toBe(false); // editing itself
});

test("CSV export: one row per session, local times, minutes", () => {
  const a = new Date(2026, 10, 2, 9, 5).getTime();
  const at = { start_ms: a, end_ms: a + 90 * 60_000 };
  expect(sessionsCsv([at, { ...at, task: 'Client, "A"', note: "header" }])).toBe(
    'start,end,minutes,task,note\r\n2026-11-02 09:05,2026-11-02 10:35,90,,\r\n2026-11-02 09:05,2026-11-02 10:35,90,"Client, ""A""",header\r\n',
  );
});

/* ---------- tasks ---------- */

const taskDb = async () => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON"); // as sqlx does in the app
  await migrate(db, migrationFiles());
  const c = { ...conn(db), select: async (sql: string, args: unknown[] = []) => db.query(sql).all(...(args as number[])) } as never;
  const color = (name: string) => (db.query("SELECT color FROM tasks WHERE name = ?1").get(name) as { color: number }).color;
  const id = (name: string) => (db.query("SELECT id FROM tasks WHERE name = ?1").get(name) as { id: number }).id;
  return { db, c, color, id };
};

test("at most 4 open tasks; ticked ones don't count and stay", async () => {
  const { c, id } = await taskDb();
  for (const n of ["a", "b", "c", "d"]) expect(await addTask(n, "", 1, 4, c)).toBe(true);
  expect(await addTask("e", "", 1, 4, c)).toBe(false);
  await tickTask(id("a"), 50, c);
  expect(await addTask("e", "", 60, 4, c)).toBe(true);
  expect(await untickTask(id("a"), 4, c)).toBe(false); // 4 open again
  // Today's list: the open ones, then the ones ticked today.
  expect((await tasksFor(0, c)).map((t) => t.name)).toEqual(["b", "c", "d", "e", "a"]);
  expect((await tasksFor(51, c)).map((t) => t.name)).toEqual(["b", "c", "d", "e"]); // ticked before today: history only
});

test("same name shares a colour, a new name gets an unused one, a rename recolours", async () => {
  const { c, color, id } = await taskDb();
  await addTask("Client site", "header", 1, 4, c);
  await addTask("client SITE", "footer", 1, 4, c);
  await addTask("Email", "", 1, 4, c);
  expect(color("client SITE")).toBe(color("Client site"));
  expect(color("Email")).not.toBe(color("Client site"));
  await editTask(id("Email"), "EMAIL", "inbox zero", c); // a case change keeps it
  expect(color("EMAIL")).toBe(color("Client site") === 0 ? 1 : 0);
  await editTask(id("EMAIL"), "Client site", "", c); // renamed onto an existing name: its colour
  expect(new Set((await allTasks(c) as Task[]).map((t) => t.color)).size).toBe(1);
});

test("switching tasks while running splits the session with no gap, or re-tags a fresh one", async () => {
  const { db, c } = await taskDb();
  await addTask("a", "", 0, 4, c);
  await addTask("b", "", 0, 4, c);
  await startSession(0, null, c);
  expect(await switchTask(MIN_SESSION_MS - 1, 1, c)).toBe("retagged"); // picked right after play
  expect(await switchTask(60_000, 2, c)).toBe("split");
  expect(db.query("SELECT start_ms, end_ms, open, task_id FROM sessions ORDER BY id").all()).toEqual([
    { start_ms: 0, end_ms: 60_000, open: 0, task_id: 1 },
    { start_ms: 60_000, end_ms: 60_000, open: 1, task_id: 2 },
  ]);
  expect(await switchTask(60_000 + STALE_MS + 30_000, null, c)).toBe("stale"); // slept: closed, nothing new
  expect(db.query("SELECT COUNT(*) AS n FROM sessions WHERE open = 1").get()).toEqual({ n: 0 });
  expect(await switchTask(300_000, null, c)).toBe("stale"); // nothing was running

  // Slept, then picked a task: the old one still ends at its heartbeat, and the pick starts work.
  await startSession(1_000_000, 1, c);
  const woke = 1_000_000 + 3 * STALE_MS;
  expect(await switchTask(woke, 2, c)).toBe("restarted");
  expect(db.query("SELECT start_ms, end_ms, open, task_id FROM sessions ORDER BY id DESC LIMIT 2").all()).toEqual([
    { start_ms: woke, end_ms: woke, open: 1, task_id: 2 },
    { start_ms: 1_000_000, end_ms: 1_000_000, open: 0, task_id: 1 },
  ]);

  // A switch that can't be saved changes nothing: the old session is still running.
  await expect(switchTask(woke + 60_000, 999, c)).rejects.toThrow(); // no such task
  expect(db.query("SELECT start_ms, task_id FROM sessions WHERE open = 1").all()).toEqual([{ start_ms: woke, task_id: 2 }]);

  expect(await editSession(1, 0, 50_000, 1, c)).toBe(true); // times and task in one go
  expect(db.query("SELECT end_ms, task_id FROM sessions WHERE id = 1").get()).toEqual({ end_ms: 50_000, task_id: 1 });
  expect(await addSession(500_000, 600_000, 2, c)).toBe(true);
  expect(db.query("SELECT task_id, open FROM sessions WHERE start_ms = 500000").get()).toEqual({ task_id: 2, open: 0 });
  await setSessionTask(1, 2, c); // a past session, tagged by hand; never the running one
  await setSessionTask(4, 1, c);
  expect(db.query("SELECT id, task_id FROM sessions WHERE id IN (1, 4)").all()).toEqual([{ id: 1, task_id: 2 }, { id: 4, task_id: 2 }]);
});

test("time per task is clipped to the range; deleting a task leaves its time untagged", async () => {
  const { db, c } = await taskDb();
  await addTask("a", "", 0, 4, c);
  db.run("INSERT INTO sessions (start_ms, end_ms, open, task_id) VALUES (0, 100, 0, 1), (100, 150, 0, NULL), (150, 400, 0, 1), (400, 500, 1, 1)");
  expect(await taskMsBetween(50, 300, c)).toEqual(new Map<number | null, number>([[1, 50 + 150], [null, 50]]));
  await deleteTask(1, c);
  expect(await taskMsBetween(0, 1000, c)).toEqual(new Map([[null, 400]]));
  expect(db.query("SELECT COUNT(*) AS n FROM tasks").get()).toEqual({ n: 0 });
});

test("the open-task limit is a setting: 4 by default, 1 to 16; lowering it closes nothing", async () => {
  expect(["", "0", "17", "2.5", "x"].map((v) => parseSettings({ max_tasks: v }).maxTasks)).toEqual([4, 4, 4, 4, 4]);
  expect(["1", "16"].map((v) => parseSettings({ max_tasks: v }).maxTasks)).toEqual([1, 16]);
  const { c, id } = await taskDb();
  for (let i = 1; i <= 16; i++) expect(await addTask(`t${i}`, "", i, 16, c)).toBe(true);
  expect(await addTask("t17", "", 17, 16, c)).toBe(false);
  await tickTask(id("t1"), 50, c);
  expect(await addTask("t17", "", 60, 4, c)).toBe(false); // lowered to 4 with 15 open
  expect(await untickTask(id("t1"), 4, c)).toBe(false);
  expect((await tasksFor(51, c)).length).toBe(15);
  expect(await untickTask(id("t1"), 16, c)).toBe(true);
});

test("the week by task: grouped by name in any case, cut into notes, adds up to the time worked", async () => {
  const { db, c } = await taskDb();
  await addTask("Client site", "header", 0, 4, c);
  await addTask("client SITE", "footer", 0, 4, c);
  await addTask("Email", "", 0, 4, c);
  await tickTask(1, 1, c);
  // One starts before the range, one is still running, one points at a task that isn't there.
  const sessions = [[0, 200, 1], [200, 250, 2], [250, 300, null], [300, 700, 3], [700, 710, 99]].map(([a, b, t], i) => ({ ...s(a!, b!), open: i === 3 ? 1 : 0, task_id: t }));
  const rows = taskRows(sessions, new Map((await allTasks(c)).map((t) => [t.id, t])), 100, 1000);
  expect(rows.map(({ name, ms, notes }) => ({ name, ms, notes }))).toEqual([
    { name: "Email", ms: 400, notes: [{ note: "", ms: 400, done: false }] },
    { name: "Client site", ms: 150, notes: [{ note: "header", ms: 100, done: true }, { note: "footer", ms: 50, done: false }] },
    { name: "Untagged", ms: 60, notes: [{ note: "", ms: 60, done: false }] },
  ]);
  expect(rows.reduce((n, r) => n + r.ms, 0)).toBe(trimmedTotal(sessions, 100, 1000));

  db.run("INSERT INTO sessions (start_ms, end_ms, open, task_id) VALUES (0, 10, 0, 1), (10, 20, 0, NULL), (20, 30, 1, 3)");
  expect((await allSessions(c)).map((x) => [x.start_ms, x.task, x.note])).toEqual([[0, "Client site", "header"], [10, null, null]]); // the CSV's rows
});

test("dragging a session's edge: snaps, stops at its neighbours, turns around past the other edge", () => {
  const S = SNAP_MS;
  expect(dragSpan(10.4 * S, 4 * S, 0, 20 * S)).toEqual({ start: 4 * S, end: 10 * S });
  expect(dragSpan(1.6 * S, 4 * S, 0, 20 * S)).toEqual({ start: 2 * S, end: 4 * S });
  expect(dragSpan(30 * S, 4 * S, 0, 20 * S + 7)).toEqual({ start: 4 * S, end: 20 * S + 7 }); // right up to the next one
  expect(dragSpan(-5 * S, 4 * S, 3 * S, 20 * S)).toEqual({ start: 3 * S, end: 4 * S });
  expect(dragSpan(4.3 * S, 4 * S, 0, 20 * S)).toBe(null); // a click, not a drag
});
