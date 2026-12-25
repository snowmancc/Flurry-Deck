mod agent;
mod board;
mod changes;
mod commands;
mod config;
mod files;
mod git;
mod launch;
mod models;
mod prompts;
mod pty;
mod watch;

use commands::AppState;
use std::sync::Mutex;
use tauri::{Emitter, Manager};

pub use agent::run_as_hook;

/// The window is gone and every program was told to end. Normal shutdown
/// follows, but it has been seen to stall and leave a windowless process
/// behind that blocks the next launch; end the process if it does.
fn exit_soon() {
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(3));
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};
            TerminateProcess(GetCurrentProcess(), 0);
        }
        std::process::exit(0);
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    // A Flurry that keeps its settings elsewhere (the tests) is another
    // application as far as "only one may run" goes, so it can be started
    // while the user's own Flurry is open, and neither disturbs the other.
    if std::env::var_os("FLURRY_CONFIG_DIR").is_some_and(|dir| !dir.is_empty()) {
        context.config_mut().identifier.push_str(".elsewhere");
    }
    tauri::Builder::default()
        // Must be the first plugin: a second launch brings the running
        // window forward and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<pty::Sessions>().kill_all();
                exit_soon();
            }
        })
        .setup(|app| {
            // FLURRY_CONFIG_DIR keeps settings somewhere else, e.g. for tests.
            let config_dir = match config::settings_dir(std::env::var_os("FLURRY_CONFIG_DIR"), || None) {
                Some(dir) => dir,
                None => app.path().app_config_dir()?,
            };
            let config_path = config_dir.join(config::FILE_NAME);
            // Agents started here are asked to say how they are doing: see `agent`.
            let hook_dir = config_dir.join("hooks");
            let hook_settings = config_dir.join("claude-hooks.json");
            let _ = std::fs::create_dir_all(&config_dir);
            let hooks_ready = std::env::current_exe()
                .ok()
                .is_some_and(|exe| std::fs::write(&hook_settings, agent::settings(&exe)).is_ok());
            let handle = app.handle().clone();
            agent::listen(hook_dir.clone(), move |word| {
                let _ = match word {
                    agent::Word::Event(event) => handle.emit("agent-event", event),
                    agent::Word::Usage(usage) => handle.emit("agent-usage", usage),
                };
            });
            let (loaded, unreadable) = config::load(&config_path);
            app.manage(AppState {
                config: Mutex::new(loaded),
                config_path,
                unreadable_copy: unreadable.map(|p| p.to_string_lossy().to_string()),
                prompts_dir: config_dir.join("prompts"),
                prompts_in_use: config_dir.join("prompts-in-use"),
                hook_dir,
                hook_settings: hooks_ready.then_some(hook_settings),
            });
            app.manage(pty::Sessions::default());
            app.manage(watch::WatchState::default());
            app.manage(changes::ChangesState::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_startup,
            commands::clipboard_picture,
            commands::create_workspace,
            commands::rename_workspace,
            commands::delete_workspace,
            commands::set_active_workspace,
            commands::create_project,
            commands::rename_project,
            commands::set_project_collapsed,
            commands::delete_project,
            commands::move_project,
            commands::create_block,
            commands::update_block,
            commands::delete_block,
            commands::move_block,
            commands::set_active_block,
            commands::set_panes,
            commands::set_split,
            commands::block_set_resume,
            commands::block_set_prompt_held,
            commands::prompts_list,
            commands::prompt_save,
            commands::prompt_delete,
            commands::prompts_reveal,
            commands::session_start,
            commands::session_write,
            commands::session_resize,
            commands::session_kill,
            commands::session_list,
            commands::dir_list,
            commands::file_preview,
            commands::file_image,
            commands::file_create,
            commands::folder_create,
            commands::entry_rename,
            commands::entry_move,
            commands::entry_delete,
            commands::entry_open,
            commands::entry_reveal,
            commands::link_open,
            commands::dir_watch,
            commands::dir_unwatch,
            commands::changes_watch,
            commands::changes_look,
            commands::changes_diff,
            commands::changes_seen_read,
            commands::changes_seen_write,
            commands::board_read,
            commands::board_stat,
            commands::board_write,
            commands::board_reveal,
        ])
        .run(context)
        .expect("error while running tauri application");
}
