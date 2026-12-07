mod away;

/// Settings' "Export CSV": write `contents` to Downloads as `name` (a bare file name). Returns the path.
#[tauri::command]
fn save_download(app: tauri::AppHandle, name: String, contents: String) -> Result<String, String> {
    use tauri::Manager;
    if name.is_empty() || name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return Err("bad file name".into());
    }
    let path = app.path().download_dir().map_err(|e| e.to_string())?.join(name);
    std::fs::write(&path, contents).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

// Settings' Quit button. The tray menu quits directly.
#[tauri::command]
fn quit(app: tauri::AppHandle) {
    app.exit(0);
}

/// Save where the windows are, now (the plugin alone saves only on a clean quit). Not the plugin's
/// own saveWindowState: that runs off the main thread and holds the plugin's lock while it asks the
/// main thread where each window is, and a window moving meanwhile (the task tab follows the pill)
/// waits for that lock on the main thread: both wait forever, the app hangs. A sync command runs on
/// the main thread, so a save and a move never overlap.
#[cfg(desktop)]
#[tauri::command]
fn save_positions(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_window_state::{AppHandleExt, StateFlags};
    app.save_window_state(StateFlags::POSITION).map_err(|e| e.to_string())
}

/// Move and resize a window in one go, so an animated grow doesn't wobble between two IPC calls.
/// Physical pixels; the pill's alarm grow (pill/useFitWindow.ts) calls it once per frame.
/// `label`: another window to move (the task tab, placed by the pill); the calling one if absent.
/// That one also goes just behind the caller, so the tab's edge tucks under the pill.
#[tauri::command]
fn set_bounds(window: tauri::WebviewWindow, label: Option<String>, x: i32, y: i32, width: u32, height: u32) -> Result<(), String> {
    use tauri::Manager;
    let window = match label {
        Some(l) => {
            let other = window.get_webview_window(&l).ok_or("no such window")?;
            #[cfg(windows)]
            {
                use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE};
                let (tab, pill) = (other.hwnd().map_err(|e| e.to_string())?, window.hwnd().map_err(|e| e.to_string())?);
                // Moved, sized and put behind the pill in one call: no wobble, and never above it.
                let ok = unsafe { SetWindowPos(tab.0 as _, pill.0 as _, x, y, width as i32, height as i32, SWP_NOACTIVATE) };
                return if ok != 0 { Ok(()) } else { Err("could not place the window".into()) };
            }
            #[cfg(not(windows))]
            other
        }
        None => window,
    };
    window.set_position(tauri::PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    window.set_size(tauri::PhysicalSize::new(width, height)).map_err(|e| e.to_string())
}

/// The one global hotkey (pause/resume), and the combo currently registered for it.
#[cfg(desktop)]
#[derive(Default)]
struct Hotkey(std::sync::Mutex<Option<tauri_plugin_global_shortcut::Shortcut>>);

/// Move the hotkey to `combo` (e.g. "Ctrl+Alt+Shift+O"); "" turns it off. Pressing it makes the
/// pill toggle, exactly like the tray's Start / Pause. Errors are shown to the user as-is.
/// The old combo is released only after the new one is taken, so a failure changes nothing.
#[cfg(desktop)]
#[tauri::command]
fn set_hotkey(app: tauri::AppHandle, state: tauri::State<Hotkey>, combo: String) -> Result<(), String> {
    use tauri::Emitter;
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

    let next = match combo.trim() {
        "" => None,
        c => Some(c.parse::<Shortcut>().map_err(|_| "That isn't a valid shortcut.".to_string())?),
    };
    let mut current = state.0.lock().unwrap();
    if *current == next {
        return Ok(());
    }
    let keys = app.global_shortcut();
    if let Some(s) = next {
        keys.on_shortcut(s, |app, _, e| {
            if e.state == ShortcutState::Pressed {
                let _ = app.emit_to("main", "tray-toggle", ());
            }
        })
        .map_err(|_| "Another app is already using that shortcut.".to_string())?;
    }
    if let Some(old) = current.take() {
        let _ = keys.unregister(old);
    }
    *current = next;
    Ok(())
}

/// Open at login is on by default: turned on at the first launch of an installed build, once.
/// A marker file records that it happened, so if the user turns it off in Settings it stays off.
/// Windows holds the setting itself (see System in SettingsWindow.tsx); nothing goes in the DB.
#[cfg(desktop)]
fn autostart_once(app: &tauri::App) {
    use tauri::Manager;
    use tauri_plugin_autostart::ManagerExt;
    if cfg!(debug_assertions) {
        return; // never register the dev exe to run at login
    }
    let Ok(dir) = app.path().app_data_dir() else { return };
    let marker = dir.join("autostart-default-applied");
    if marker.exists() {
        return;
    }
    match app.autolaunch().enable() {
        Ok(()) => {
            let _ = std::fs::create_dir_all(&dir);
            let _ = std::fs::write(&marker, "");
        }
        Err(e) => eprintln!("could not turn on open at login: {e}"),
    }
}

#[cfg(desktop)]
fn show_settings(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The pill has no taskbar entry and no close button, so the tray is the way back to it.
/// Left-click opens settings; right-click shows the menu.
#[cfg(desktop)]
fn tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{Emitter, Manager};

    // ponytail: one "Start / Pause" item, not a label that tracks the timer. Sync it if people ask.
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "toggle", "Start / Pause", true, None::<&str>)?,
            &MenuItem::with_id(app, "snooze", "Snooze reminders 30 min", true, None::<&str>)?,
            &MenuItem::with_id(app, "done", "Done for today", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "pill", "Show pill", true, None::<&str>)?,
            &MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "Quit On Hours", true, None::<&str>)?,
        ],
    )?;

    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().expect("bundle icon").clone())
        .tooltip("On Hours")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            // The timer lives in the pill's webview, so ask it to toggle.
            "toggle" => {
                let _ = app.emit_to("main", "tray-toggle", ());
            }
            // Reminders live in the pill too: it saves them and pauses for "Done for today".
            "snooze" => {
                let _ = app.emit_to("main", "tray-snooze", ());
            }
            "done" => {
                let _ = app.emit_to("main", "tray-done", ());
            }
            // Show only, never hide: a hidden pill is a forgotten timer.
            "pill" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_always_on_top(true); // re-raise it if another app has covered it
                }
            }
            "settings" => show_settings(app),
            // The pill pauses the running session, then calls `quit`. If its webview is stuck,
            // quit anyway after 2s: the tray must always be able to close the app.
            "quit" => {
                if app.emit_to("main", "tray-quit", ()).is_err() {
                    app.exit(0);
                    return;
                }
                let app = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(2));
                    app.exit(0);
                });
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
            {
                show_settings(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

// Never edit a migration that has shipped; add the next version instead.
fn migrations() -> Vec<tauri_plugin_sql::Migration> {
    vec![
        tauri_plugin_sql::Migration {
            version: 1,
            description: "init",
            sql: include_str!("../migrations/0001_init.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 2,
            description: "week start",
            sql: include_str!("../migrations/0002_start_day.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 3,
            description: "show in recordings",
            sql: include_str!("../migrations/0003_show_in_recordings.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 4,
            description: "pill theme",
            sql: include_str!("../migrations/0004_pill_theme.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 5,
            description: "breaks",
            sql: include_str!("../migrations/0005_breaks.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 6,
            description: "pc on",
            sql: include_str!("../migrations/0006_awake.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 7,
            description: "stretch goal",
            sql: include_str!("../migrations/0007_stretch.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 8,
            description: "goal per day",
            sql: include_str!("../migrations/0008_day_goal.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
        tauri_plugin_sql::Migration {
            version: 9,
            description: "tasks",
            sql: include_str!("../migrations/0009_tasks.sql"),
            kind: tauri_plugin_sql::MigrationKind::Up,
        },
    ]
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // Desktop-only plugins (their crates are only in Cargo.toml for non-mobile targets).
    #[cfg(desktop)]
    let builder = builder
        // One app at a time: two pills on one DB would fight over the open session.
        // A second launch shows the running pill instead. Must be the first plugin.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            use tauri::Manager;
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        // Start at login. Windows itself stores whether it's on (no DB setting), so the
        // Settings switch reads/writes it directly via isEnabled / enable / disable.
        .plugin(tauri_plugin_autostart::Builder::new().build())
        // Remember where windows were. Position only: sizes come from tauri.conf.json,
        // and the hidden settings window must not reopen visible.
        // Must be registered on the builder (not in .setup()): it hooks window creation,
        // and the config windows already exist by the time .setup() runs.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(tauri_plugin_window_state::StateFlags::POSITION)
                // The task tab is placed by the pill, never restored. Kept out of the plugin, it also
                // stays out of the plugin's lock as it follows the pill (see save_positions).
                .with_denylist(&["tasks"])
                .build(),
        )
        // Updates from GitHub Releases, signed with the key in tauri.conf.json. See pill/useAutoUpdate.ts.
        .plugin(tauri_plugin_updater::Builder::new().build())
        // The global pause/resume hotkey. Registered from set_hotkey below.
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(Hotkey::default());

    builder
        // The DB is opened and migrated at startup (see `plugins.sql.preload` in tauri.conf.json).
        .plugin(
            tauri_plugin_sql::Builder::new()
                .add_migrations("sqlite:on-hours.db", migrations())
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![quit, save_download, set_hotkey, set_bounds, save_positions, away::away, away::input_now])
        .setup(|_app| {
            #[cfg(desktop)]
            {
                tray(_app)?;
                autostart_once(_app);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(all(test, desktop))]
mod tests {
    /// Every combo the settings recorder can produce (lib/hotkey.ts) must parse.
    #[test]
    fn recorder_combos_parse() {
        use tauri_plugin_global_shortcut::Shortcut;
        for c in ["Ctrl+Alt+Shift+O", "Alt+1", "Ctrl+Shift+Space", "Ctrl+F9", "Alt+ArrowUp", "Ctrl+Numpad5", "Ctrl+Backquote", "Ctrl+Enter"] {
            assert!(c.parse::<Shortcut>().is_ok(), "{c}");
        }
        assert!("Ctrl+Nonsense".parse::<Shortcut>().is_err());
    }
}
