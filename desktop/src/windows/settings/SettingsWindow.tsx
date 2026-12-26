import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import "./settings.css"; // before the chart's CSS, matching the original cascade order
import { useSettings } from "../../hooks/useSettings";
import { allSessions, backupTo, quitApp } from "../../lib/db";
import { sessionsCsv } from "../../lib/format";
import { downloadDir, join } from "@tauri-apps/api/path";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { comboFromPress, showCombo } from "../../lib/hotkey";
import { ALARM_FACTOR, CHECK_IN_MIN, DEFAULT_SETTINGS, LONG_PAUSE_MIN, MAX_TASKS, PAUSE_AFTER_MIN, STRETCH_MIN } from "../../lib/settings";
import { applyTheme, getTheme } from "../../lib/theme";
import HistoryChart from "../../components/history/HistoryChart";
import { themeById } from "../../themes/registry";
import StylePicker from "./StylePicker";

// Jan 7 2024 was a Sunday, so index 0 = Sunday, in the user's language.
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 7 + i).toLocaleDateString(undefined, { weekday: "long" }));

type SettingsApi = ReturnType<typeof useSettings>;

const WEEKDAYS_NARROW = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 7 + i).toLocaleDateString(undefined, { weekday: "narrow" }));

/** Rest days: no reminders, and a missed one isn't held against the week. Off by default. */
function RestDaysRow({ settings, save }: SettingsApi) {
  const order = Array.from({ length: 7 }, (_, i) => (settings.weekStart + i) % 7);
  const flip = (d: number, on: boolean) => {
    const next = on ? [...settings.restDays, d].sort() : settings.restDays.filter((x) => x !== d);
    save("rest_days", next.join(","), { ...settings, restDays: next });
  };
  return (
    <div className="row">
      <span className="row-copy">
        <span id="rest-label">Rest days</span>
        <small>{settings.restDays.length ? "No reminders, and not held against the week." : "None: every day nags until the goal."}</small>
      </span>
      <div className="segmented rest-days" role="group" aria-labelledby="rest-label">
        {order.map((d) => (
          <label key={d} title={WEEKDAYS[d]}>
            <input type="checkbox" className="sr-only" aria-label={WEEKDAYS[d]} checked={settings.restDays.includes(d)} onChange={(e) => flip(d, e.target.checked)} />
            <span>{WEEKDAYS_NARROW[d]}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * A number field that may be mid-edit ("" or "1.") without saving. Shows the saved value once
 * settings load; saves only values `parse` accepts. `lazy`: save on Enter or leaving the field
 * (`commit`), not each keystroke, and only a changed value; an unaccepted one goes back to the saved.
 */
function useNumberField(saved: number, loaded: boolean, parse: (text: string) => number | null, save: (n: number) => void, lazy = false) {
  const [text, setText] = useState(String(saved));
  useEffect(() => {
    if (loaded) setText(String(saved));
  }, [loaded]);
  const onChange = (next: string) => {
    setText(next);
    const n = parse(next);
    if (n !== null && !lazy) save(n);
  };
  const commit = () => {
    const n = parse(text);
    if (n === null) setText(String(saved));
    else if (n !== saved) save(n);
  };
  return [text, onChange, commit] as const;
}

function PillPrefs({ settings, save }: SettingsApi) {
  const onButton = (on: boolean) => save("pill_settings_button", on ? "1" : "0", { ...settings, pillSettingsButton: on });
  const onRecordings = (show: boolean) =>
    save("show_in_recordings", show ? "1" : "0", { ...settings, showInRecordings: show });

  return (
    <section className="preferences" aria-labelledby="pill-heading">
      <h2 id="pill-heading">Pill</h2>
      <div className="row">
        <span className="row-copy"><span id="style-label">Style</span><small>How the pill looks.</small></span>
        <StylePicker value={settings.pillTheme} labelledBy="style-label" onPick={(id) => save("pill_theme", id, { ...settings, pillTheme: id })} />
      </div>
      <div className="row">
        <span className="row-copy"><span id="appearance-label">Appearance</span><small>System follows your device.</small></span>
        <div className="segmented" role="radiogroup" aria-labelledby="appearance-label">
          {(["system", "light", "dark"] as const).map((t) => (
            <label key={t}>
              <input type="radio" name="appearance" className="sr-only" defaultChecked={getTheme() === t} onChange={() => applyTheme(t)} />
              <span>{t[0].toUpperCase() + t.slice(1)}</span>
            </label>
          ))}
        </div>
      </div>
      <label className="row">
        <span className="row-copy"><span>Open tasks</span><small>The most you can have open at once. Lowering it closes none.</small></span>
        <select aria-label="Open tasks at once" value={settings.maxTasks} onChange={(e) => save("max_tasks", e.target.value, { ...settings, maxTasks: Number(e.target.value) })}>
          {Array.from({ length: MAX_TASKS.max }, (_, i) => <option key={i} value={i + MAX_TASKS.min}>{i + MAX_TASKS.min}</option>)}
        </select>
      </label>
      <label className="row">
        <span className="row-copy"><span>Settings button</span><small>Right-click the pill for breaks and settings.</small></span>
        <input type="checkbox" role="switch" className="switch" checked={settings.pillSettingsButton} onChange={(e) => onButton(e.target.checked)} />
      </label>
      <label className="row">
        <span className="row-copy"><span>Show in screen recordings</span><small>Off hides the pill from recordings and screen shares.</small></span>
        <input type="checkbox" role="switch" className="switch" checked={settings.showInRecordings} onChange={(e) => onRecordings(e.target.checked)} />
      </label>
    </section>
  );
}

/**
 * The two idle settings, in minutes, 0 for off: when the bubble checks in, and when the timer
 * pauses. "Pause after" must come later than "Check in after"; a value that breaks that isn't saved.
 */
function IdleRows({ settings, loaded, save }: SettingsApi) {
  const MIN = 60_000;
  const checkIn = settings.checkInMs / MIN;
  const pauseAfter = settings.pauseAfterMs / MIN;
  const minutes = (t: string, r: { min: number; max: number }) => (t === "0" ? 0 : /^[0-9]+$/.test(t) && Number(t) >= r.min && Number(t) <= r.max ? Number(t) : null);
  const parseCheck = (t: string) => { const n = minutes(t, CHECK_IN_MIN); return n === null || (n && pauseAfter && n >= pauseAfter) ? null : n; };
  const parsePause = (t: string) => { const n = minutes(t, PAUSE_AFTER_MIN); return n === null || (n && checkIn && n <= checkIn) ? null : n; };
  const [checkText, onCheck] = useNumberField(checkIn, loaded, parseCheck, (n) => save("check_in_min", String(n), { ...settings, checkInMs: n * MIN }));
  const [pauseText, onPause] = useNumberField(pauseAfter, loaded, parsePause, (n) => save("pause_after_min", String(n), { ...settings, pauseAfterMs: n * MIN }));
  const checkBad = checkText !== "" && parseCheck(checkText) === null;
  const pauseBad = pauseText !== "" && parsePause(pauseText) === null;

  return (
    <>
      <label className="row">
        <span className="row-copy">
          <span>Check in after</span>
          <small className={checkBad ? "row-error" : undefined}>
            {checkBad ? `${CHECK_IN_MIN.min}–${CHECK_IN_MIN.max} min, before "Pause after", or 0 for off.` : checkIn ? "No keyboard or mouse this long: a bubble asks if you're still there." : "Off."}
          </small>
        </span>
        <span className="field">
          <input aria-label="Check in after, in minutes, 0 for off" type="number" min={0} max={CHECK_IN_MIN.max} step={1} value={checkText} onChange={(e) => onCheck(e.target.value)} />
          <span aria-hidden="true">min</span>
        </span>
      </label>
      <label className="row">
        <span className="row-copy">
          <span>Pause after</span>
          <small className={pauseBad ? "row-error" : undefined}>
            {pauseBad ? `${PAUSE_AFTER_MIN.min}–${PAUSE_AFTER_MIN.max} min, after "Check in after", or 0 for off.` : pauseAfter ? "The timer pauses at your last input, and asks when you're back." : "Off. Locking the PC still pauses the timer."}
          </small>
        </span>
        <span className="field">
          <input aria-label="Pause after, in minutes, 0 for off" type="number" min={0} max={PAUSE_AFTER_MIN.max} step={5} value={pauseText} onChange={(e) => onPause(e.target.value)} />
          <span aria-hidden="true">min</span>
        </span>
      </label>
    </>
  );
}

/** "Stretch by": when the goal is met while working, the bubble offers this much more for today. */
function StretchRow({ settings, loaded, save }: SettingsApi) {
  const mins = settings.stretchMs / 60_000;
  const parse = (t: string) => (t === "0" ? 0 : /^[0-9]+$/.test(t) && Number(t) >= STRETCH_MIN.min && Number(t) <= STRETCH_MIN.max ? Number(t) : null);
  const [text, onText] = useNumberField(mins, loaded, parse, (n) => save("stretch_min", String(n), { ...settings, stretchMs: n * 60_000 }));
  const bad = text !== "" && parse(text) === null;
  return (
    <label className="row">
      <span className="row-copy">
        <span>Stretch by</span>
        <small className={bad ? "row-error" : undefined}>
          {bad ? `${STRETCH_MIN.min}–${STRETCH_MIN.max} min, or 0 for off.` : mins ? "Goal met while working: offers this much more, just for today." : "Off. Meeting the goal never asks for more."}
        </small>
      </span>
      <span className="field">
        <input aria-label="Stretch by, in minutes, 0 for off" type="number" min={0} max={STRETCH_MIN.max} step={5} value={text} onChange={(e) => onText(e.target.value)} />
        <span aria-hidden="true">min</span>
      </span>
    </label>
  );
}

function DailyRhythm(api: SettingsApi) {
  const { settings, loaded, save } = api;
  // Lazy: a new goal drops today's stretch, so typing "4" on the way to "4.5" mustn't.
  const [goalText, onGoal, commitGoal] = useNumberField(
    settings.dailyGoalMs / 3_600_000,
    loaded,
    // At least 1 minute once rounded, like parseSettings: a 0-minute goal would reload as the default.
    (t) => (t !== "" && Math.round(Number(t) * 60) >= 1 && Number(t) <= 24 ? Number(t) : null),
    (h) => {
      const min = Math.round(h * 60);
      save("daily_goal_min", String(min), { ...settings, dailyGoalMs: min * 60_000 });
    },
    true,
  );
  const parsePause = (t: string) => (/^\d+$/.test(t) && Number(t) >= LONG_PAUSE_MIN.min && Number(t) <= LONG_PAUSE_MIN.max ? Number(t) : null);
  const [pauseText, onPause] = useNumberField(
    settings.longPauseMs / 60_000,
    loaded,
    parsePause,
    (min) => save("long_pause_min", String(min), { ...settings, longPauseMs: min * 60_000 }),
  );
  const pauseBad = pauseText !== "" && parsePause(pauseText) === null;
  const parseAlarm = (t: string) => (t !== "" && Number(t) >= ALARM_FACTOR.min && Number(t) <= ALARM_FACTOR.max ? Number(t) : null);
  const [alarmText, onAlarm] = useNumberField(
    settings.alarmFactor,
    loaded,
    parseAlarm,
    (x) => save("alarm_factor", String(x), { ...settings, alarmFactor: x }),
  );

  const alarmBad = alarmText !== "" && parseAlarm(alarmText) === null;

  const onDayStart = (value: string) => {
    if (value) save("day_start", value, { ...settings, dayStart: value });
  };
  const onWeekStart = (value: string) => save("week_start", value, { ...settings, weekStart: Number(value) });

  return (
    <section className="preferences" aria-labelledby="daily-heading">
      <h2 id="daily-heading">Daily rhythm</h2>
      <label className="row">
        <span className="row-copy"><span>Daily goal</span><small>Your minimum focused time.</small></span>
        <span className="field">
          <input aria-label="Daily goal in hours" type="number" min={0.5} max={24} step={0.5} value={goalText} onChange={(e) => onGoal(e.target.value)}
            onBlur={commitGoal} onKeyDown={(e) => e.key === "Enter" && commitGoal()}
          />
          <span aria-hidden="true">h</span>
        </span>
      </label>
      <StretchRow {...api} />
      <label className="row">
        <span className="row-copy"><span>Day starts at</span><small>When a new day begins.</small></span>
        <input aria-label="Day starts at" type="time" value={settings.dayStart} onChange={(e) => onDayStart(e.target.value)} />
      </label>
      <label className="row">
        <span className="row-copy"><span>Week starts on</span><small>First column of the history chart.</small></span>
        <select aria-label="Week starts on" value={settings.weekStart} onChange={(e) => onWeekStart(e.target.value)}>
          {WEEKDAYS.map((name, i) => <option key={i} value={i}>{name}</option>)}
        </select>
      </label>
      <label className="row">
        <span className="row-copy">
          <span>Long pause after</span>
          <small className={pauseBad ? "row-error" : undefined}>{pauseBad ? `${LONG_PAUSE_MIN.min}–${LONG_PAUSE_MIN.max} whole minutes.` : "When a paused pill turns red."}</small>
        </span>
        <span className="field">
          <input
            aria-label="Long pause after, in minutes" type="number" min={LONG_PAUSE_MIN.min} max={LONG_PAUSE_MIN.max} step={5}
            value={pauseText} onChange={(e) => onPause(e.target.value)}
          />
          <span aria-hidden="true">min</span>
        </span>
      </label>
      <label className="row">
        <span className="row-copy">
          <span>Alarm after</span>
          <small className={alarmBad ? "row-error" : undefined}>
            {alarmBad ? `${ALARM_FACTOR.min} to ${ALARM_FACTOR.max} times the long pause.` : `Times the long pause: the pill grows and shakes at ${Math.round((settings.longPauseMs / 60_000) * settings.alarmFactor)} min.`}
          </small>
        </span>
        <span className="field">
          <input
            aria-label="Alarm after, in long pauses" type="number" min={ALARM_FACTOR.min} max={ALARM_FACTOR.max} step={0.25}
            value={alarmText} onChange={(e) => onAlarm(e.target.value)}
          />
          <span aria-hidden="true">×</span>
        </span>
      </label>
      <RestDaysRow {...api} />
      <IdleRows {...api} />
    </section>
  );
}

/**
 * The global pause/resume key. Click it, press the new combo; Backspace turns it off, Esc cancels.
 * While recording the hotkey is released, otherwise Windows would deliver the current combo to
 * the shortcut instead of to this window, and it could never be chosen again.
 * Rust registers it and says why when it can't (another app owns it), so we only save what worked.
 */
function HotkeyRow({ settings, loaded, save }: SettingsApi) {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState("");

  const apply = (combo: string) =>
    invoke("set_hotkey", { combo }).then(
      () => {
        setError("");
        return true;
      },
      (e) => {
        setError(String(e));
        return false;
      },
    );

  // Show right away if the saved combo can't be registered (e.g. another app took it since).
  useEffect(() => {
    if (isTauri() && loaded) void apply(settings.hotkey);
  }, [loaded, settings.hotkey]);

  const start = () => {
    setRecording(true);
    void apply(""); // release it; cancel() or a new choice puts a hotkey back
  };
  const cancel = () => {
    setRecording(false);
    void apply(settings.hotkey);
  };
  const choose = async (combo: string) => {
    if (await apply(combo)) save("hotkey", combo, { ...settings, hotkey: combo });
    else void apply(settings.hotkey); // e.g. taken by another app: keep the old one working
  };

  const onKeyDown = async (e: React.KeyboardEvent) => {
    if (!recording) return;
    e.preventDefault();
    if (e.key === "Escape") return cancel();
    const combo = e.key === "Backspace" ? "" : comboFromPress(e.nativeEvent);
    if (combo === null) return; // only modifiers so far
    setRecording(false);
    await choose(combo);
  };

  return (
    <div className="row">
      <span className="row-copy">
        <span id="hotkey-label">Pause / resume hotkey</span>
        <small className={error ? "row-error" : undefined} role={error ? "alert" : undefined}>
          {error || (recording ? "Press the new keys. Esc cancels, Backspace turns it off." : "Works from any app.")}
        </small>
      </span>
      <span className="hotkey-controls">
        {settings.hotkey !== DEFAULT_SETTINGS.hotkey && !recording && (
          <button type="button" className="hotkey-reset" onClick={() => void choose(DEFAULT_SETTINGS.hotkey)}>
            Reset
          </button>
        )}
        <button
          type="button" className="hotkey" aria-labelledby="hotkey-label" disabled={!isTauri()}
          onClick={start} onKeyDown={onKeyDown} onBlur={() => recording && cancel()}
        >
          {recording ? "Press keys…" : settings.hotkey ? showCombo(settings.hotkey) : "Off"}
        </button>
      </span>
    </div>
  );
}

/**
 * Your data, out: every session as a CSV, or a full copy of the database. Both land in Downloads,
 * named by date, and the file is shown in Explorer.
 */
function DataRow() {
  const [note, setNote] = useState("");
  const today = new Date().toLocaleDateString("sv"); // 2026-11-27
  const done = (path: string) => {
    setNote(`Saved to ${path}`);
    revealItemInDir(path).catch(() => { });
  };
  const fail = (what: string) => (e: unknown) => {
    console.error(what, e);
    setNote(`Couldn't ${what}. Try again.`);
  };
  const exportCsv = () =>
    allSessions()
      .then((s) => invoke<string>("save_download", { name: `on-hours-sessions-${today}.csv`, contents: "\uFEFF" + sessionsCsv(s) }))
      .then(done, fail("export your sessions"));
  const backup = async () => {
    try {
      const path = await join(await downloadDir(), `on-hours-backup-${today}-${Date.now() % 100000}.db`);
      await backupTo(path);
      done(path);
    } catch (e) {
      fail("back up the database")(e);
    }
  };
  return (
    <div className="row">
      <span className="row-copy">
        <span>Your data</span>
        <small role="status">{note || "Sessions as a spreadsheet, or a full backup. Saved to Downloads."}</small>
      </span>
      <span className="hotkey-controls">
        <button type="button" className="hotkey-reset" disabled={!isTauri()} onClick={() => void exportCsv()}>Export CSV</button>
        <button type="button" className="hotkey-reset" disabled={!isTauri()} onClick={() => void backup()}>Back up</button>
      </span>
    </div>
  );
}

function System(api: SettingsApi) {
  // Windows owns this setting (Settings → Apps → Startup), so we read it from there
  // instead of the DB: whatever Windows says is what the switch shows.
  const [autostart, setAutostart] = useState(false);
  const devBuild = import.meta.env.DEV; // never register the debug exe to run at login

  useEffect(() => {
    if (!isTauri()) return;
    const refresh = () => isEnabled().then(setAutostart).catch((e) => console.error("could not read autostart", e));
    refresh();
    // The window is hidden, not closed: re-check when it comes back, in case it was changed in Windows.
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  const onAutostart = async (on: boolean) => {
    try {
      await (on ? enable() : disable());
    } catch (e) {
      console.error("could not change autostart", e);
    }
    setAutostart(await isEnabled()); // show what Windows actually did
  };

  return (
    <section className="preferences" aria-labelledby="system-heading">
      <h2 id="system-heading">System</h2>
      <label className="row">
        <span className="row-copy">
          <span>Open at login</span>
          <small>{devBuild ? "Available in the installed app." : "Start the timer when you sign in to Windows."}</small>
        </span>
        <input
          type="checkbox" role="switch" className="switch" disabled={devBuild || !isTauri()}
          checked={autostart} onChange={(e) => onAutostart(e.target.checked)}
        />
      </label>
      <HotkeyRow {...api} />
      <DataRow />
    </section>
  );
}

/**
 * "v0.1.1" in the footer, and "Update to 0.1.2" beside it when a release is out. The pill already
 * updates by itself during a long pause (pill/useAutoUpdate.ts); this is for not waiting. Installing
 * closes and restarts the app; a running session carries on (db.ts recoverOpenSession).
 */
function AppVersion() {
  const [version, setVersion] = useState("");
  const [update, setUpdate] = useState<Update | null>(null);
  const [state, setState] = useState<"idle" | "updating" | "failed">("idle");

  useEffect(() => {
    if (!isTauri()) return;
    getVersion().then(setVersion).catch(() => { });
    if (import.meta.env.DEV) return; // dev builds are never updated
    let found = false;
    // The window is hidden, not closed, so look again whenever it is opened. One small request.
    const look = () => {
      if (!found) check().then((u) => { found = !!u; setUpdate(u); }).catch((e) => console.error("update check failed", e));
    };
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);

  const install = () => {
    setState("updating");
    update?.downloadAndInstall().catch((e) => {
      console.error("could not install update", e);
      setState("failed");
    });
  };

  if (!version) return null;
  return (
    <p className="app-version">
      <span>v{version}</span>
      {update && state === "updating" && <span>Updating to {update.version}…</span>}
      {update && state !== "updating" && (
        <button type="button" className="link" onClick={install}>
          {state === "failed" ? "Update failed, try again" : `Update to ${update.version}`}
        </button>
      )}
    </p>
  );
}

function SettingsWindow() {
  const settingsApi = useSettings();
  const { settings } = settingsApi;
  const appTheme = themeById(settings.pillTheme).id;

  // Like an editor theme: the pill style also sets this window's colours and font, never its layout.
  // The palettes live in themes/<id>/app.css; with none set, the app's own tokens apply.
  useEffect(() => {
    document.documentElement.dataset.appTheme = appTheme;
  }, [appTheme]);

  // Closing the window only hides it, so the pill can reopen it.
  useEffect(() => {
    if (!isTauri()) return; // design preview in a plain browser
    const win = getCurrentWindow();
    const unlisten = win.onCloseRequested((e) => {
      e.preventDefault();
      win.hide();
    });
    return () => {
      unlisten.then((off) => off());
    };
  }, []);

  // The record first, preferences after: you open this window to see how the week went.
  return (
    <main className="settings">
      <header>
        <h1>On Hours</h1>
      </header>

      <HistoryChart goalMs={settings.dailyGoalMs} dayStart={settings.dayStart} weekStart={settings.weekStart} restDays={settings.restDays} />

      <h2 className="back-matter">Preferences</h2>
      <PillPrefs {...settingsApi} />
      <DailyRhythm {...settingsApi} />
      <System {...settingsApi} />

      <footer className="settings-foot">
        <button type="button" className="quit" onClick={() => void quitApp()}>
          Quit On Hours
        </button>
        <AppVersion />
      </footer>
    </main>
  );
}

export default SettingsWindow;
