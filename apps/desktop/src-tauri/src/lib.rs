use std::sync::Mutex;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_autostart::ManagerExt;

/// 22×22 RGBA PNG dedicated tray icon embedded at compile time so it is always
/// available regardless of the working directory at runtime.  22 px matches the
/// macOS menu-bar icon height; Windows and Linux scale it automatically.
/// Tauri's `image-png` feature must be enabled in Cargo.toml
/// (it is — see `features = ["tray-icon", "image-png"]`).
const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-icon.png");

/// Event emitted from the tray menu when the user clicks "Start Workout".
const MANUAL_PROMPT_EVENT: &str = "musclemon://prompt/manual";

struct PetLabelState(Mutex<tauri::menu::MenuItem<tauri::Wry>>);
struct AutostartMenuItemState(Mutex<tauri::menu::MenuItem<tauri::Wry>>);

#[tauri::command]
fn update_tray_pet_label(
    label: String,
    state: tauri::State<'_, PetLabelState>,
) -> Result<(), String> {
    let item = state.0.lock().map_err(|_| "lock poisoned".to_string())?;
    item.set_text(label).map_err(|e| e.to_string())
}

/// Returns whether autostart / login-item is currently enabled.
#[tauri::command]
fn get_autostart_enabled(app: tauri::AppHandle) -> Result<bool, String> {
    app.autolaunch()
        .is_enabled()
        .map_err(|e| e.to_string())
}

/// Enables or disables autostart / login-item from the frontend settings panel.
#[tauri::command]
fn set_autostart_enabled(enabled: bool, app: tauri::AppHandle) -> Result<(), String> {
    let mgr = app.autolaunch();
    if enabled {
        mgr.enable().map_err(|e| e.to_string())?;
    } else {
        mgr.disable().map_err(|e| e.to_string())?;
    }
    // Mirror the new label in the tray menu item.
    let new_label = if enabled {
        "✓ Launch at Login"
    } else {
        "Launch at Login"
    };
    if let Some(state) = app.try_state::<AutostartMenuItemState>() {
        if let Ok(item) = state.0.lock() {
            item.set_text(new_label).ok();
        }
    }
    Ok(())
}

pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        // Register autostart plugin. On macOS a LaunchAgent plist is used;
        // on Windows a registry Run key; on Linux an XDG autostart .desktop file.
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .invoke_handler(tauri::generate_handler![
            update_tray_pet_label,
            get_autostart_enabled,
            set_autostart_enabled
        ])
        .setup(|app| {
            // macOS: hide from Dock — the app lives only in the menu bar.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            // Register as a login item on first launch so the app restarts after
            // reboot. `enable()` is idempotent — subsequent launches are no-ops.
            app.autolaunch().enable().ok();
            let autostart_on = app
                .autolaunch()
                .is_enabled()
                .unwrap_or(true);
            let autostart_label = if autostart_on {
                "✓ Launch at Login"
            } else {
                "Launch at Login"
            };

            // Build the initial menu with a "Loading pet…" placeholder.
            let autostart_item =
                MenuItem::with_id(app, "autostart", autostart_label, true, None::<&str>)?;
            let sep_autostart = PredefinedMenuItem::separator(app)?;
            let pet_label =
                MenuItem::with_id(app, "pet_label", "Loading pet…", false, None::<&str>)?;
            let open = MenuItem::with_id(app, "open", "Open Musclemon", true, None::<&str>)?;
            let workout = MenuItem::with_id(app, "workout", "Start Workout", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &autostart_item,
                    &sep_autostart,
                    &pet_label,
                    &open,
                    &workout,
                    &separator,
                    &quit,
                ],
            )?;

            let tray_icon = Image::from_bytes(TRAY_ICON_BYTES)?;

            TrayIconBuilder::with_id("main")
                .icon(tray_icon)
                .tooltip("Musclemon — click to open")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "autostart" => {
                        let mgr = app.autolaunch();
                        let currently = mgr.is_enabled().unwrap_or(false);
                        if currently {
                            mgr.disable().ok();
                        } else {
                            mgr.enable().ok();
                        }
                        let new_state = mgr.is_enabled().unwrap_or(!currently);
                        let new_label = if new_state {
                            "✓ Launch at Login"
                        } else {
                            "Launch at Login"
                        };
                        if let Some(state) = app.try_state::<AutostartMenuItemState>() {
                            if let Ok(item) = state.0.lock() {
                                item.set_text(new_label).ok();
                            }
                        }
                    }
                    "open" => {
                        if let Some(window) = app.get_webview_window("main") {
                            if let Err(error) = window.show().and_then(|_| window.set_focus()) {
                                eprintln!("failed to open Musclemon window: {error}");
                            }
                        }
                    }
                    "workout" => {
                        if let Err(error) = app.emit(MANUAL_PROMPT_EVENT, ()) {
                            eprintln!("failed to emit {MANUAL_PROMPT_EVENT}: {error}");
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(window) = tray.app_handle().get_webview_window("main") {
                            let is_visible = match window.is_visible() {
                                Ok(v) => v,
                                Err(error) => {
                                    eprintln!(
                                        "failed to inspect Musclemon window visibility: {error}"
                                    );
                                    return;
                                }
                            };

                            let result = if is_visible {
                                window.hide()
                            } else {
                                window.show().and_then(|_| window.set_focus())
                            };

                            if let Err(error) = result {
                                eprintln!("failed to toggle Musclemon window: {error}");
                            }
                        }
                    }
                })
                .build(app)?;

            app.manage(PetLabelState(Mutex::new(pet_label)));
            app.manage(AutostartMenuItemState(Mutex::new(autostart_item)));

            Ok::<(), Box<dyn std::error::Error>>(())
        })
        .on_window_event(|window, event| match event {
            // Close-to-tray: hide instead of destroying so the app persists until tray Quit.
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                window.hide().ok();
                api.prevent_close();
            }
            _ => {}
        })
        .run(tauri::generate_context!());

    if let Err(error) = result {
        eprintln!("error while running Musclemon desktop app: {error}");
    }
}
