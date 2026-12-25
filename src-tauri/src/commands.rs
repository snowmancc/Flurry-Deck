//! Thin Tauri command wrappers around the pure modules.

use crate::files::{self, Entry, Preview};
use crate::board::{self, BoardFile};
use crate::changes::{ChangesState, Listed};
use crate::git::{self, Diff};
use crate::models::{AppConfig, AppError, AppResult, Pane, SessionInfo, KIND_CHANGES, KIND_CLI, KIND_DIRECTORY, KIND_WHITEBOARD};
use crate::pty::{Sessions, Spawn};
use crate::watch::WatchState;
use crate::prompts::{self, Prompt};
use crate::{config, launch};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;

pub struct AppState {
    pub config: Mutex<AppConfig>,
    pub config_path: PathBuf,
    /// Where settings that could not be read at startup were copied to.
    pub unreadable_copy: Option<String>,
    /// Where the system prompts are, each in a file of its own.
    pub prompts_dir: PathBuf,
    /// Where each block's copy of the one it was last started with is.
    pub prompts_in_use: PathBuf,
    /// Where agents started here leave word of themselves.
    pub hook_dir: PathBuf,
    /// The settings that make Claude Code do so; None when they could not be written.
    pub hook_settings: Option<PathBuf>,
}

impl AppState {
    /// Apply a change to a copy of the config, persist it, then commit it.
    /// If saving fails, the in-memory config is left as it was.
    fn mutate<T>(&self, f: impl FnOnce(&mut AppConfig) -> AppResult<T>) -> AppResult<(AppConfig, T)> {
        let mut guard = self.config.lock().unwrap();
        let mut next = guard.clone();
        let value = f(&mut next)?;
        config::save(&self.config_path, &next)?;
        *guard = next.clone();
        Ok((next, value))
    }

    fn change(&self, f: impl FnOnce(&mut AppConfig) -> AppResult<()>) -> AppResult<AppConfig> {
        self.mutate(f).map(|(config, _)| config)
    }

    /// Where a changes block keeps which files the user has seen.
    fn seen_file(&self, block_id: &str) -> PathBuf {
        let dir = self.config_path.parent().map(PathBuf::from).unwrap_or_default();
        dir.join("changes-seen").join(format!("{block_id}.json"))
    }

    /// The blocks are gone: so is what was kept for them.
    fn forget(&self, block_ids: &[String]) {
        for id in block_ids {
            if safe_id(id) {
                let _ = std::fs::remove_file(self.seen_file(id));
                let _ = std::fs::remove_file(prompts::in_use(&self.prompts_in_use, id));
            }
        }
    }
}

/// A block's id, as made here, is safe to name a file with.
fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Startup {
    config: AppConfig,
    /// Set when the saved settings could not be read: where they were kept.
    unreadable_copy: Option<String>,
}

#[tauri::command]
pub fn get_startup(state: State<AppState>) -> Startup {
    Startup {
        config: state.config.lock().unwrap().clone(),
        unreadable_copy: state.unreadable_copy.clone(),
    }
}

// ---- Workspaces ----

#[tauri::command]
pub fn create_workspace(state: State<AppState>, name: String) -> AppResult<AppConfig> {
    state.change(|c| config::create_workspace(c, &name).map(|_| ()))
}

#[tauri::command]
pub fn rename_workspace(state: State<AppState>, id: String, name: String) -> AppResult<AppConfig> {
    state.change(|c| config::rename_workspace(c, &id, &name))
}

#[tauri::command]
pub fn delete_workspace(
    state: State<AppState>,
    sessions: State<Sessions>,
    watching: State<WatchState>,
    changes: State<ChangesState>,
    id: String,
) -> AppResult<AppConfig> {
    let (cfg, gone) = state.mutate(|c| config::delete_workspace(c, &id))?;
    sessions.drop_blocks(&gone);
    watching.drop_blocks(&gone);
    changes.drop_blocks(&gone);
    state.forget(&gone);
    Ok(cfg)
}

#[tauri::command]
pub fn set_active_workspace(state: State<AppState>, id: String) -> AppResult<AppConfig> {
    state.change(|c| config::set_active_workspace(c, &id))
}

// ---- Projects ----

#[tauri::command]
pub fn create_project(state: State<AppState>, workspace_id: String, name: String) -> AppResult<AppConfig> {
    state.change(|c| config::create_project(c, &workspace_id, &name).map(|_| ()))
}

#[tauri::command]
pub fn rename_project(state: State<AppState>, id: String, name: String) -> AppResult<AppConfig> {
    state.change(|c| config::rename_project(c, &id, &name))
}

#[tauri::command]
pub fn set_project_collapsed(state: State<AppState>, id: String, collapsed: bool) -> AppResult<AppConfig> {
    state.change(|c| config::set_project_collapsed(c, &id, collapsed))
}

#[tauri::command]
pub fn delete_project(
    state: State<AppState>,
    sessions: State<Sessions>,
    watching: State<WatchState>,
    changes: State<ChangesState>,
    id: String,
) -> AppResult<AppConfig> {
    let (cfg, gone) = state.mutate(|c| config::delete_project(c, &id))?;
    sessions.drop_blocks(&gone);
    watching.drop_blocks(&gone);
    changes.drop_blocks(&gone);
    state.forget(&gone);
    Ok(cfg)
}

#[tauri::command]
pub fn move_project(state: State<AppState>, id: String, before: Option<String>) -> AppResult<AppConfig> {
    state.change(|c| config::move_project(c, &id, before.as_deref()))
}

// ---- Blocks ----

#[tauri::command]
pub fn create_block(
    state: State<AppState>,
    project_id: String,
    name: String,
    kind: String,
    cwd: String,
    command: String,
    file: Option<String>,
    prompt: Option<String>,
) -> AppResult<AppConfig> {
    state.change(|c| {
        let id = config::create_block(c, &project_id, &name, &kind, &cwd, &command, file.as_deref().unwrap_or(""))?;
        config::set_block_prompt(c, &id, prompt.as_deref().unwrap_or(""))?;
        ensure_board(c, &id)
    })
}

/// A whiteboard's file is made when the block is pointed at it; one that is
/// already there is the drawing the block shows, and is left as it is.
fn ensure_board(config: &AppConfig, block_id: &str) -> AppResult<()> {
    match config::block(config, block_id) {
        Some(b) if b.kind == KIND_WHITEBOARD => board::ensure(&board::path(&b.cwd, &b.file)),
        _ => Ok(()),
    }
}

#[tauri::command]
pub fn update_block(
    state: State<AppState>,
    id: String,
    name: String,
    cwd: String,
    command: String,
    file: Option<String>,
    prompt: Option<String>,
) -> AppResult<AppConfig> {
    state.change(|c| {
        config::update_block(c, &id, &name, &cwd, &command, file.as_deref().unwrap_or(""))?;
        if let Some(prompt) = &prompt {
            config::set_block_prompt(c, &id, prompt)?;
        }
        ensure_board(c, &id)
    })
}

#[tauri::command]
pub fn delete_block(
    state: State<AppState>,
    sessions: State<Sessions>,
    watching: State<WatchState>,
    changes: State<ChangesState>,
    id: String,
) -> AppResult<AppConfig> {
    let cfg = state.change(|c| config::delete_block(c, &id))?;
    watching.drop_blocks(std::slice::from_ref(&id));
    changes.drop_blocks(std::slice::from_ref(&id));
    state.forget(std::slice::from_ref(&id));
    sessions.drop_blocks(&[id]);
    Ok(cfg)
}

#[tauri::command]
pub fn set_panes(
    state: State<AppState>,
    id: String,
    panes: Vec<Pane>,
    pan_x: i32,
    pan_y: i32,
    zoom: Option<i32>,
) -> AppResult<AppConfig> {
    state.change(|c| {
        config::set_panes(c, &id, &panes, pan_x, pan_y)?;
        zoom.map_or(Ok(()), |z| config::set_zoom(c, &id, z))
    })
}

#[tauri::command]
pub fn set_split(
    state: State<AppState>,
    id: String,
    layout: String,
    cells: Vec<String>,
    ratios: Vec<i32>,
) -> AppResult<AppConfig> {
    state.change(|c| config::set_split(c, &id, &layout, &cells, &ratios))
}

#[tauri::command]
pub fn move_block(
    state: State<AppState>,
    id: String,
    project_id: String,
    before: Option<String>,
) -> AppResult<AppConfig> {
    state.change(|c| config::move_block(c, &id, &project_id, before.as_deref()))
}

#[tauri::command]
pub fn set_active_block(
    state: State<AppState>,
    workspace_id: String,
    block_id: Option<String>,
) -> AppResult<AppConfig> {
    state.change(|c| config::set_active_block(c, &workspace_id, block_id.as_deref()))
}

// ---- Terminal sessions ----

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SessionExit {
    id: String,
    code: Option<u32>,
}

#[tauri::command]
pub fn block_set_resume(state: State<AppState>, id: String, resume: String) -> AppResult<AppConfig> {
    state.change(|c| config::set_block_resume(c, &id, &resume))
}

/// Keep which system prompt the block's conversation goes by, by its mark.
#[tauri::command]
pub fn block_set_prompt_held(state: State<AppState>, id: String, mark: String) -> AppResult<AppConfig> {
    state.change(|c| config::set_block_prompt_held(c, &id, &mark))
}

// ---- System prompts ----

#[tauri::command(async)]
pub fn prompts_list(state: State<AppState>) -> Vec<Prompt> {
    prompts::list(&state.prompts_dir)
}

/// Keep a prompt, new or changed; blocks that use one that is renamed follow
/// it. Refused as a "conflict" when it was changed elsewhere meanwhile.
#[tauri::command(async)]
pub fn prompt_save(
    state: State<AppState>,
    original: Option<String>,
    name: String,
    text: String,
    expected: Option<String>,
) -> AppResult<AppConfig> {
    let kept = prompts::save(&state.prompts_dir, original.as_deref(), &name, &text, expected.as_deref())?;
    match original {
        Some(from) if from != kept => state.change(|c| {
            config::rename_prompt(c, &from, &kept);
            Ok(())
        }),
        _ => Ok(state.config.lock().unwrap().clone()),
    }
}

/// To the recycle bin. Blocks that use it keep its name: their next start
/// asks for another, rather than going without in silence.
#[tauri::command(async)]
pub fn prompt_delete(state: State<AppState>, name: String) -> AppResult<()> {
    prompts::delete(&state.prompts_dir, &name)
}

/// Open the folder the prompts are in with the system's file manager.
#[tauri::command(async)]
pub fn prompts_reveal(app: AppHandle, state: State<AppState>) -> AppResult<()> {
    std::fs::create_dir_all(&state.prompts_dir).map_err(AppError::io)?;
    app.opener().open_path(state.prompts_dir.to_string_lossy(), None::<&str>).map_err(AppError::io)
}

/// Start the block's program, or show again the one it is already running
/// (what that one has printed so far is replayed to `on_output`).
#[tauri::command(async)]
pub fn session_start(
    app: AppHandle,
    state: State<AppState>,
    sessions: State<Sessions>,
    block_id: String,
    cols: u16,
    rows: u16,
    resume: Option<bool>,
    without_prompt: Option<bool>,
    on_output: Channel<InvokeResponseBody>,
) -> AppResult<SessionInfo> {
    let block = config::block(&state.config.lock().unwrap(), &block_id)
        .ok_or_else(|| AppError::not_found("找不到工作區塊"))?;
    if block.kind != KIND_CLI {
        return Err(AppError::invalid("這個工作區塊不是終端機"));
    }
    let sink: crate::pty::Sink =
        Box::new(move |bytes| on_output.send(InvokeResponseBody::Raw(bytes.to_vec())).is_ok());

    // One session per block: an existing one is shown again, not doubled.
    if let Some(existing) = sessions.running_for(&block_id) {
        return sessions.attach(&existing.id, sink, cols, rows);
    }

    let cwd = PathBuf::from(&block.cwd);
    if !cwd.is_dir() {
        return Err(AppError::not_found(format!("找不到啟動目錄：{}", block.cwd)));
    }
    // Going on with the last conversation runs the command the program gave
    // for that, in place of the block's own.
    let resumed = resume.unwrap_or(false) && launch::is_resume(&block.resume);
    let wanted = if resumed { &block.resume } else { &block.command };
    // The block's system prompt goes along at every start, and also when a
    // conversation is gone on with: without it, it would be lost as soon as
    // the conversation is compacted. One that cannot be had stops the start.
    let carries = !block.prompt.is_empty()
        && !without_prompt.unwrap_or(false)
        && crate::agent::takes_prompt(&block.command)
        && crate::agent::takes_prompt(wanted);
    let (wanted, prompt_mark) = if carries && safe_id(&block_id) {
        let text = prompts::text(&state.prompts_dir, &block.prompt)?;
        let copy = prompts::hand_over(&state.prompts_in_use, &block_id, &text)?;
        (crate::agent::with_prompt(wanted, &copy), prompts::mark(&text))
    } else {
        (wanted.clone(), String::new())
    };
    // Claude Code is asked to say how it is doing; what the block shows as its command stays as written.
    let run = match &state.hook_settings {
        Some(settings) => crate::agent::with_hooks(&wanted, settings),
        None => wanted,
    };
    let (program, args) = launch::resolve(&run);
    let env = vec![
        (crate::agent::ENV_DIR.to_string(), state.hook_dir.to_string_lossy().to_string()),
        (crate::agent::ENV_BLOCK.to_string(), block_id.clone()),
    ];
    sessions.start(
        Spawn {
            block_id,
            command: block.command,
            prompt_mark,
            program,
            args,
            env,
            cwd,
            cols,
            rows,
        },
        sink,
        Box::new(move |id, code| {
            let _ = app.emit("session-exit", SessionExit { id, code });
        }),
    )
}

#[tauri::command]
pub fn session_write(sessions: State<Sessions>, id: String, data: String) -> AppResult<()> {
    sessions.write(&id, data.as_bytes())
}

#[tauri::command]
pub fn session_resize(sessions: State<Sessions>, id: String, cols: u16, rows: u16) -> AppResult<()> {
    sessions.resize(&id, cols, rows)
}

#[tauri::command]
pub fn session_kill(sessions: State<Sessions>, id: String) {
    sessions.kill(&id);
}

#[tauri::command]
pub fn session_list(sessions: State<Sessions>) -> Vec<SessionInfo> {
    sessions.list()
}

// ---- Directory blocks ----

/// The folder of a directory block. Every path the view sends is checked
/// against it, so the block cannot reach anything outside.
fn dir_root(state: &State<AppState>, block_id: &str) -> AppResult<PathBuf> {
    let block = config::block(&state.config.lock().unwrap(), block_id)
        .ok_or_else(|| AppError::not_found("找不到工作區塊"))?;
    if block.kind != KIND_DIRECTORY {
        return Err(AppError::invalid("這個工作區塊不是目錄"));
    }
    Ok(PathBuf::from(block.cwd))
}

/// The folder of a block whose files can be opened and shown: a directory
/// block's, or a changes block's.
fn files_root(state: &State<AppState>, block_id: &str) -> AppResult<PathBuf> {
    let block = config::block(&state.config.lock().unwrap(), block_id)
        .ok_or_else(|| AppError::not_found("找不到工作區塊"))?;
    if block.kind != KIND_DIRECTORY && block.kind != KIND_CHANGES {
        return Err(AppError::invalid("這個工作區塊沒有檔案"));
    }
    Ok(PathBuf::from(block.cwd))
}

fn text(path: PathBuf) -> String {
    path.to_string_lossy().to_string()
}

#[tauri::command(async)]
pub fn dir_list(state: State<AppState>, block_id: String, path: String) -> AppResult<Vec<Entry>> {
    files::list(&dir_root(&state, &block_id)?, &PathBuf::from(path))
}

#[tauri::command(async)]
pub fn file_preview(state: State<AppState>, block_id: String, path: String) -> AppResult<Preview> {
    files::preview(&dir_root(&state, &block_id)?, &PathBuf::from(path))
}

/// An image file's contents, as raw bytes.
#[tauri::command(async)]
pub fn file_image(state: State<AppState>, block_id: String, path: String) -> AppResult<tauri::ipc::Response> {
    files::image_bytes(&dir_root(&state, &block_id)?, &PathBuf::from(path)).map(tauri::ipc::Response::new)
}

#[tauri::command(async)]
pub fn file_create(state: State<AppState>, block_id: String, dir: String, name: String) -> AppResult<String> {
    files::create_file(&dir_root(&state, &block_id)?, &PathBuf::from(dir), &name).map(text)
}

#[tauri::command(async)]
pub fn folder_create(state: State<AppState>, block_id: String, dir: String, name: String) -> AppResult<String> {
    files::create_folder(&dir_root(&state, &block_id)?, &PathBuf::from(dir), &name).map(text)
}

#[tauri::command(async)]
pub fn entry_rename(state: State<AppState>, block_id: String, path: String, name: String) -> AppResult<String> {
    files::rename(&dir_root(&state, &block_id)?, &PathBuf::from(path), &name).map(text)
}

#[tauri::command(async)]
pub fn entry_move(state: State<AppState>, block_id: String, path: String, dir: String) -> AppResult<String> {
    files::move_into(&dir_root(&state, &block_id)?, &PathBuf::from(path), &PathBuf::from(dir)).map(text)
}

/// To the system's recycle bin.
#[tauri::command(async)]
pub fn entry_delete(state: State<AppState>, block_id: String, path: String) -> AppResult<()> {
    files::delete(&dir_root(&state, &block_id)?, &PathBuf::from(path))
}

/// Open a file or folder with the program the system uses for it.
#[tauri::command(async)]
pub fn entry_open(app: AppHandle, state: State<AppState>, block_id: String, path: String) -> AppResult<()> {
    files::inside(&files_root(&state, &block_id)?, &PathBuf::from(&path))?;
    app.opener().open_path(path, None::<&str>).map_err(AppError::io)
}

/// Show a file or folder in the system's file manager.
#[tauri::command(async)]
pub fn entry_reveal(app: AppHandle, state: State<AppState>, block_id: String, path: String) -> AppResult<()> {
    files::inside(&files_root(&state, &block_id)?, &PathBuf::from(&path))?;
    app.opener().reveal_item_in_dir(&path).map_err(AppError::io)
}

/// Open a link from a document in the system's browser or mail program.
#[tauri::command(async)]
pub fn link_open(app: AppHandle, url: String) -> AppResult<()> {
    let lower = url.to_ascii_lowercase();
    if !["http://", "https://", "mailto:"].iter().any(|p| lower.starts_with(p)) {
        return Err(AppError::invalid("只能開啟網頁或電子郵件連結"));
    }
    app.opener().open_url(url, None::<&str>).map_err(AppError::io)
}

/// The most a picture on the clipboard may hold to be taken: a few large screens side by side.
const PICTURE_MOST: usize = 64_000_000;

/// The picture on the clipboard, e.g. a screenshot just taken with the system's
/// own tool: its width and height (four bytes each, low byte first), then its
/// points as red, green, blue and alpha. Nothing at all when the clipboard
/// holds no picture. Only ever read when the user asks to mark a screenshot.
#[tauri::command(async)]
pub fn clipboard_picture() -> AppResult<tauri::ipc::Response> {
    let none = || tauri::ipc::Response::new(Vec::new());
    // Tests name a file that stands for the clipboard, so the real one is neither read nor set.
    if let Some(stand_in) = std::env::var_os("FLURRY_TEST_CLIPBOARD").filter(|p| !p.is_empty()) {
        return Ok(tauri::ipc::Response::new(std::fs::read(stand_in).unwrap_or_default()));
    }
    let Ok(mut clipboard) = arboard::Clipboard::new() else { return Ok(none()) };
    let Ok(picture) = clipboard.get_image() else { return Ok(none()) };
    let points = picture.width.saturating_mul(picture.height);
    if points == 0 || picture.bytes.len() != points.saturating_mul(4) {
        return Ok(none());
    }
    if points > PICTURE_MOST {
        return Err(AppError::invalid("剪貼簿裡的圖片太大了"));
    }
    let mut out = Vec::with_capacity(8 + picture.bytes.len());
    out.extend_from_slice(&(picture.width as u32).to_le_bytes());
    out.extend_from_slice(&(picture.height as u32).to_le_bytes());
    out.extend_from_slice(&picture.bytes);
    Ok(tauri::ipc::Response::new(out))
}

/// Watch the block's folder, in place of the one watched before; changes
/// arrive as `dir-changed` events.
#[tauri::command(async)]
pub fn dir_watch(
    app: AppHandle,
    state: State<AppState>,
    watching: State<WatchState>,
    block_id: String,
) -> AppResult<()> {
    let root = dir_root(&state, &block_id)?;
    if !root.is_dir() {
        return Err(AppError::not_found(format!("找不到資料夾：{}", root.display())));
    }
    watching
        .watch(&block_id, &root, move |changes| {
            let _ = app.emit("dir-changed", changes);
        })
        .map_err(|e| AppError::new("io", format!("無法監看資料夾：{e}")))
}

#[tauri::command]
pub fn dir_unwatch(watching: State<WatchState>, block_id: String) {
    watching.unwatch(&block_id);
}

// ---- Changes blocks ----

/// The folder of a changes block.
fn changes_root(state: &State<AppState>, block_id: &str) -> AppResult<PathBuf> {
    let block = config::block(&state.config.lock().unwrap(), block_id)
        .ok_or_else(|| AppError::not_found("找不到工作區塊"))?;
    if block.kind != KIND_CHANGES {
        return Err(AppError::invalid("這個工作區塊不是變更區塊"));
    }
    Ok(PathBuf::from(block.cwd))
}

/// Keep the block's list up to date, on screen or not; lists arrive as
/// `changes-listed` events. Asked again for the same folder, it looks again
/// and returns the last list known.
#[tauri::command(async)]
pub fn changes_watch(
    app: AppHandle,
    state: State<AppState>,
    changes: State<ChangesState>,
    block_id: String,
) -> AppResult<Option<Listed>> {
    let folder = changes_root(&state, &block_id)?;
    Ok(changes.watch(&block_id, &folder, move |listed| {
        let _ = app.emit("changes-listed", listed);
    }))
}

/// Look again now, e.g. when the window is come back to.
#[tauri::command]
pub fn changes_look(changes: State<ChangesState>, block_id: String) {
    changes.look(&block_id);
}

/// One file's differences; `path` (and `from`, where a renamed file was) as
/// the list gives them, from the block's folder.
#[tauri::command(async)]
pub fn changes_diff(state: State<AppState>, block_id: String, path: String, from: Option<String>) -> AppResult<Diff> {
    let folder = changes_root(&state, &block_id)?;
    git::diff(&folder, &path, from.as_deref()).map_err(|p| AppError::new("io", p.message()))
}

/// What the user had seen when they last said so; null when never.
#[tauri::command(async)]
pub fn changes_seen_read(state: State<AppState>, block_id: String) -> AppResult<Option<String>> {
    changes_root(&state, &block_id)?;
    if !safe_id(&block_id) {
        return Err(AppError::invalid("工作區塊的編號不正確"));
    }
    match std::fs::read_to_string(state.seen_file(&block_id)) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(AppError::io(e)),
    }
}

/// The most that is kept of what was seen.
const SEEN_MOST: usize = 4 * 1024 * 1024;

/// Keep what the user has seen: kept with Flurry's settings, not in the project.
#[tauri::command(async)]
pub fn changes_seen_write(state: State<AppState>, block_id: String, content: String) -> AppResult<()> {
    changes_root(&state, &block_id)?;
    if !safe_id(&block_id) {
        return Err(AppError::invalid("工作區塊的編號不正確"));
    }
    if content.len() > SEEN_MOST || serde_json::from_str::<serde_json::Value>(&content).is_err() {
        return Err(AppError::invalid("紀錄的內容不正確"));
    }
    let file = state.seen_file(&block_id);
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(AppError::io)?;
    }
    let part = file.with_extension("json.part");
    std::fs::write(&part, content).map_err(AppError::io)?;
    std::fs::rename(&part, &file).map_err(AppError::io)
}

// ---- Whiteboard blocks ----

/// The file of a whiteboard block.
fn board_path(state: &State<AppState>, block_id: &str) -> AppResult<PathBuf> {
    let block = config::block(&state.config.lock().unwrap(), block_id)
        .ok_or_else(|| AppError::not_found("找不到工作區塊"))?;
    if block.kind != KIND_WHITEBOARD {
        return Err(AppError::invalid("這個工作區塊不是白板"));
    }
    Ok(board::path(&block.cwd, &block.file))
}

#[tauri::command(async)]
pub fn board_read(state: State<AppState>, block_id: String) -> AppResult<BoardFile> {
    board::read(&board_path(&state, &block_id)?)
}

/// When the file was last changed; null when it is not there.
#[tauri::command(async)]
pub fn board_stat(state: State<AppState>, block_id: String) -> AppResult<Option<u64>> {
    Ok(board::stat(&board_path(&state, &block_id)?))
}

/// Save the drawing; refused as a "conflict" when the file is not the one
/// the view last saw (`expected`), unless `expected` is null. Returns the
/// file's new change time.
#[tauri::command(async)]
pub fn board_write(
    state: State<AppState>,
    block_id: String,
    content: String,
    expected: Option<u64>,
) -> AppResult<u64> {
    board::write(&board_path(&state, &block_id)?, &content, expected)
}

/// Show the drawing's file in the system's file manager.
#[tauri::command(async)]
pub fn board_reveal(app: AppHandle, state: State<AppState>, block_id: String) -> AppResult<()> {
    let path = board_path(&state, &block_id)?;
    app.opener().reveal_item_in_dir(&path).map_err(AppError::io)
}
