# Plan: tasks

Goal: name what you're working on, switch between up to 4 open tasks without stopping the timer,
tick them done, and see where the hours went. With no task the pill looks and works exactly as
today.

Status: draft, 2026-12-04. Decided with the user:
- At most 4 open (unticked) tasks. Ticked tasks stay, with no limit, and keep their hours.
- Ticking a task keeps the timer running; you pick the next one or carry on untagged.
- Play always starts untagged.
- A task is a name plus an optional note. Same name, same colour.
- The stats are a third History view next to Timeline and Daily totals, and Timeline gets a
  "Show tasks" toggle that colours its blocks.
- Tasks can be edited and deleted later.
- The pill never moves or grows for tasks. Empty space never blocks clicks to the apps behind.

## The hover: a second window, not a bigger pill

The pill window stays exactly as it is: same size, same position, same code
(`useFitWindow`, the alarm grow, the drag saver, `bubble.ts`, `confetti.ts` and `useAlarm` all
read the pill window's own rect, so changing that rect would ripple through all of them).

The task tab is its own small window, labelled `tasks`, built like the bubble (`tauri.conf.json`):
transparent, no decorations, no shadow, always on top, no taskbar entry, hidden at start. The pill
places it flush on its top edge, using the same placement as `placeBubble` in `lib/bubble.ts`.

Why this meets "the pill doesn't move" and "the back stays clickable":
- The pill window is never resized or moved for tasks, so it cannot jump.
- The tab window is sized to exactly what it shows, so there is no invisible margin that eats
  clicks. When it's hidden, nothing is there at all.
- No cursor polling and no click-through tricks (`set_ignore_cursor_events`) are needed.

The tab has three sizes, each fixed, and it changes size only while your mouse is on it:

| State | Shows | Size (CSS px) |
| --- | --- | --- |
| hidden | nothing | – |
| strip | "+ Add a task" (ghost), or the current task with its time | pill width − 24 × 30 |
| list | up to 4 open tasks, today's ticked ones, the add row | pill width − 24 × up to 5 rows + ticked (scrolls past 8) |

A resize grows the tab window upward, so its top moves while its bottom stays on the pill.
`set_bounds` (lib.rs) moves and then resizes in two OS calls. If that shows a one-frame wobble on
the tab, switch `set_bounds` to a single Win32 `SetWindowPos`. This affects the tab only, never
the pill.

### When the tab shows

- **No open tasks:**
  - Hover the pill for 250 ms and the ghost strip "+ Add a task" fades in.
  - Once the mouse is off both the pill and the tab for 400 ms, it fades out.
  - That grace period covers the trip across the seam between the two windows.
- **Open tasks, timer on a task:** the strip stays, showing the current task and its time today.
- **Open tasks, untagged (play starts untagged):** the strip shows only on hover, reading
  "Untagged · pick a task", plus a one-click chip for the last task used.
- **Click the strip** to open the list. Click outside it, or leave it for 400 ms, to close it,
  except while typing.
- **Hidden whenever any of these holds:**
  - The alarm is on: the pill grows, and the alarm owns the moment.
  - The pill is being dragged: hide on the first `onMoved`, then place again 300 ms after the last.
  - The pill is hidden.
  - "Done for today" is on.
- **The away bubble wins.** While it shows, the tab hides, because both sit above the pill.
  Stacking them is a later polish item.
- **Top of the screen:** with no room above, the tab goes below the pill and the list opens
  downward, just as the bubble flips.

### Keyboard

The bubble is `focus: false`. The tab window has to take focus to type, so:
- Clicking the add row or the pencil calls `setFocus()` on it.
- Enter saves, and Esc cancels and closes.
- The window does not grab focus by itself: hover never steals focus from the app you're in.

### Who owns what

As with the bubble, the pill owns the state and the database, and the tab only draws and asks:
- The pill sends `tasks-show` with `{ tasks, currentId, todayMsById, theme, below, mode }`. It
  sends it on every change, and once a minute while running, so the tab's minutes tick.
- The tab sends `tasks-act` with one of:
  - `{ pick | add | edit | tick | untick | delete, ... }`, which the pill applies before sending
    `tasks-show` again;
  - `hover-in | hover-out`, which feed the shared 400 ms grace timer.

The tab is styled after the pill's theme, like `BubbleWindow.tsx`, using CSS variables per
theme, so it suits all three styles.

## Data (migration 9)

```sql
CREATE TABLE tasks (
  id      INTEGER PRIMARY KEY,
  name    TEXT NOT NULL,          -- trimmed, 1..40 chars
  note    TEXT NOT NULL DEFAULT '', -- 0..60 chars
  color   INTEGER NOT NULL,       -- index into an 8-colour palette
  made_ms INTEGER NOT NULL,
  done_ms INTEGER                 -- NULL = open
);
ALTER TABLE sessions ADD COLUMN task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL;
```

`db.ts` additions. Each takes `conn = db`, like the rest of the file, and the rules live in the
SQL, like `FREE`:
- **`addTask(name, note)`**
  - Inserts only `WHERE (SELECT COUNT(*) FROM tasks WHERE done_ms IS NULL) < 4` and returns false
    at the cap.
  - Colour: the colour of any task with the same name, matched without regard to case; otherwise
    the lowest palette index no other name uses (wrapping past 8).
- **`editTask(id, name, note)`**
  - A rename picks up the new name's colour, or keeps its own if the name is new.
  - Editing a task changes its past stats too, because it is the same task.
- **`tickTask(id, t)` / `untickTask(id)`**
  - Unticking obeys the cap of 4.
- **`deleteTask(id)`**
  - Its sessions become untagged (`ON DELETE SET NULL`). Needs `PRAGMA foreign_keys = ON`; check
    whether the plugin sets it, or clear the sessions in the same statement batch.
  - The UI confirms first: "Its 1h 12m becomes untagged."
- **`switchTask(t, taskId | null)`**, while running:
  - If the open session is under 5 s old, set its `task_id` in place (the same misclick rule as
    `pauseSession`).
  - Otherwise close it at `t` and open a new one at `t` with `task_id`, in one transaction.
  - Today's total is unchanged, and the pause and nag logic never sees a pause.
- **Picking a task while paused:** it starts the timer on that task. Plain play still starts
  untagged.
- **`taskTotals(from, to)`**: each task's ms in the range, clipped to the range like
  `finishedTotal`, plus untagged time (`task_id IS NULL`).
- **Leave alone:** `startSession` (untagged) and the heartbeat, apart from the open session
  keeping its `task_id`.

Tests (`tests/db.test.ts`):
- The cap of 4, for add and for untick.
- Colours: same name gives the same colour, a new name takes the next free one, and a rename
  changes colour.
- Switching: under and over 5 s, and the day total is unchanged.
- Deleting a task makes its time untagged.
- `taskTotals` clips at the day start, and tagged plus untagged equals the day total.

## History

`HistoryChart.tsx` gets a third view: `totals | timeline | tasks`.
- **Tasks view:** for the chosen week, one bar per name in its colour, cut into notes, with each
  note's time underneath and ✓ on ticked ones, plus an Untagged row. The rows add up to the week's
  total. It uses the existing week paging; Today/Month are left out for now.
- **Timeline:** a "Show tasks" switch, remembered in localStorage like `history-view`. When on,
  each session block takes its task's colour, untagged stays as today, and the hover tip names the
  task.
- **Website:** the site imports these components via `@app`. The new props stay optional, so
  `website/` builds unchanged (check with `bun run build` there). A tasks demo on the site is
  left out for now.
- **Session editor:** no task picker for now. Add it if you find yourself wanting to re-tag past
  sessions.

## Order of work

Each phase is its own commit on a `feat/tasks` branch:
1. Migration 9 and the `db.ts` functions, with tests. No UI.
2. The `tasks` window, always visible, no hover yet: strip, list, add, edit, delete, tick and
   untick, switching. Check the feel on the dev build.
3. Hover reveal and placement: the 250/400 ms timings, following drags, flipping at the top, and
   hiding during the alarm, the bubble, the drag and "Done for today".
4. History: the Tasks view and the timeline toggle.
5. Pass over the 3 pill themes, and the website build.

## Not doing now

- Linear sync, reordering, drag handles, due dates, estimates, sub-tasks.
- A task picker in the session editor.
- Today/Month ranges in the Tasks view.
- Stacking the bubble above the tab.

## Risks

- Focus: an always-on-top window taking the keyboard can feel grabby. It takes focus only on an
  explicit click.
- The seam between the two windows: tune the grace period by feel, on a real mouse.
- Multi-monitor and DPI changes while the tab is open: place it again on the pill's
  `onScaleChanged` as well.
