//! Settings: pure operations on `AppConfig` plus atomic load/save.

use crate::{board, launch};
use crate::models::{
    AppConfig, AppError, AppResult, Block, Pane, Project, Workspace, KIND_CLI, KIND_DIRECTORY, KIND_WHITEBOARD,
    KIND_CHANGES, KIND_SPLIT, KIND_WINDOWS,
};
use std::io::Write;
use std::path::{Path, PathBuf};

pub const FILE_NAME: &str = "flurry.json";

/// Write through a temporary file beside the target, so a crash or a full
/// disk never leaves a half-written file in its place.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let dir = path
        .parent()
        .ok_or_else(|| AppError::invalid("無效的路徑"))?;
    let name = path
        .file_name()
        .ok_or_else(|| AppError::invalid("無效的路徑"))?
        .to_string_lossy();
    let tmp = dir.join(format!(".{name}.flurry-tmp"));
    let result = (|| -> std::io::Result<()> {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(AppError::io)
}

/// Read the settings. A file that is there but cannot be understood is first
/// copied aside (the copy's path is returned), so that starting from nothing
/// never overwrites the only copy of the user's setup.
pub fn load(path: &Path) -> (AppConfig, Option<PathBuf>) {
    let Ok(text) = std::fs::read_to_string(path) else {
        if path.exists() {
            return (AppConfig::default(), keep_unreadable(path));
        }
        return (AppConfig::default(), None);
    };
    match serde_json::from_str(&text) {
        Ok(config) => (config, None),
        Err(_) => (AppConfig::default(), keep_unreadable(path)),
    }
}

fn keep_unreadable(path: &Path) -> Option<PathBuf> {
    let dir = path.parent()?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let copy = dir.join(format!("flurry.unreadable-{stamp}.json"));
    std::fs::copy(path, &copy).ok().map(|_| copy)
}

pub fn save(path: &Path, config: &AppConfig) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(AppError::io)?;
    }
    let json = serde_json::to_string_pretty(config).map_err(AppError::io)?;
    atomic_write(path, json.as_bytes())
}

/// Where settings are kept: where `FLURRY_CONFIG_DIR` says (tests), else the
/// system's place for this application.
pub fn settings_dir(
    overridden: Option<std::ffi::OsString>,
    system: impl FnOnce() -> Option<PathBuf>,
) -> Option<PathBuf> {
    match overridden {
        Some(dir) if !dir.is_empty() => Some(PathBuf::from(dir)),
        _ => system(),
    }
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn clean_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::invalid("名稱不可為空白"));
    }
    if name.chars().count() > 80 || name.chars().any(|c| c.is_control()) {
        return Err(AppError::invalid("名稱必須是 80 字以內的一行文字"));
    }
    Ok(name.to_string())
}

/// A block that shows other blocks has no folder; every other kind needs one that is there.
fn clean_cwd(kind: &str, cwd: &str) -> AppResult<String> {
    if kind == KIND_WINDOWS || kind == KIND_SPLIT {
        return Ok(String::new());
    }
    let cwd = cwd.trim();
    if cwd.is_empty() {
        return Err(AppError::invalid("請指定資料夾"));
    }
    if !Path::new(cwd).is_dir() {
        return Err(AppError::invalid(format!("找不到資料夾：{cwd}")));
    }
    let trimmed = cwd.trim_end_matches(['/', '\\']);
    // A drive's root keeps its separator: "C:" alone means something else.
    if trimmed.ends_with(':') || trimmed.is_empty() {
        return Ok(cwd.to_string());
    }
    Ok(trimmed.to_string())
}

// ---- Looking things up ----

fn workspace_mut<'a>(config: &'a mut AppConfig, id: &str) -> AppResult<&'a mut Workspace> {
    config
        .workspaces
        .iter_mut()
        .find(|w| w.id == id)
        .ok_or_else(|| AppError::not_found("找不到 workspace"))
}

/// The workspace that holds the project.
fn workspace_of_project<'a>(config: &'a mut AppConfig, project_id: &str) -> AppResult<&'a mut Workspace> {
    config
        .workspaces
        .iter_mut()
        .find(|w| w.projects.iter().any(|p| p.id == project_id))
        .ok_or_else(|| AppError::not_found("找不到專案區塊"))
}

fn project_mut<'a>(config: &'a mut AppConfig, project_id: &str) -> AppResult<&'a mut Project> {
    config
        .workspaces
        .iter_mut()
        .flat_map(|w| w.projects.iter_mut())
        .find(|p| p.id == project_id)
        .ok_or_else(|| AppError::not_found("找不到專案區塊"))
}

/// The workspace that holds the block.
fn workspace_of_block<'a>(config: &'a mut AppConfig, block_id: &str) -> AppResult<&'a mut Workspace> {
    config
        .workspaces
        .iter_mut()
        .find(|w| w.projects.iter().any(|p| p.blocks.iter().any(|b| b.id == block_id)))
        .ok_or_else(|| AppError::not_found("找不到工作區塊"))
}

fn block_mut<'a>(config: &'a mut AppConfig, block_id: &str) -> AppResult<&'a mut Block> {
    config
        .workspaces
        .iter_mut()
        .flat_map(|w| w.projects.iter_mut())
        .flat_map(|p| p.blocks.iter_mut())
        .find(|b| b.id == block_id)
        .ok_or_else(|| AppError::not_found("找不到工作區塊"))
}

pub fn block(config: &AppConfig, block_id: &str) -> Option<Block> {
    config
        .workspaces
        .iter()
        .flat_map(|w| w.projects.iter())
        .flat_map(|p| p.blocks.iter())
        .find(|b| b.id == block_id)
        .cloned()
}

fn block_ids(projects: &[Project]) -> Vec<String> {
    projects
        .iter()
        .flat_map(|p| p.blocks.iter().map(|b| b.id.clone()))
        .collect()
}

// ---- Workspaces ----

pub fn create_workspace(config: &mut AppConfig, name: &str) -> AppResult<String> {
    let name = clean_name(name)?;
    let id = new_id();
    config.workspaces.push(Workspace {
        id: id.clone(),
        name,
        ..Default::default()
    });
    config.active_workspace_id = Some(id.clone());
    Ok(id)
}

pub fn rename_workspace(config: &mut AppConfig, id: &str, name: &str) -> AppResult<()> {
    let name = clean_name(name)?;
    workspace_mut(config, id)?.name = name;
    Ok(())
}

/// Returns the blocks that went with it, so their programs can be ended.
pub fn delete_workspace(config: &mut AppConfig, id: &str) -> AppResult<Vec<String>> {
    let at = config
        .workspaces
        .iter()
        .position(|w| w.id == id)
        .ok_or_else(|| AppError::not_found("找不到 workspace"))?;
    let removed = config.workspaces.remove(at);
    if config.active_workspace_id.as_deref() == Some(id) {
        // The neighbour takes its place: the one after it, else the one before.
        let next = config.workspaces.get(at).or_else(|| config.workspaces.last());
        config.active_workspace_id = next.map(|w| w.id.clone());
    }
    Ok(block_ids(&removed.projects))
}

pub fn set_active_workspace(config: &mut AppConfig, id: &str) -> AppResult<()> {
    workspace_mut(config, id)?;
    config.active_workspace_id = Some(id.to_string());
    Ok(())
}

// ---- Projects ----

pub fn create_project(config: &mut AppConfig, workspace_id: &str, name: &str) -> AppResult<String> {
    let name = clean_name(name)?;
    let id = new_id();
    workspace_mut(config, workspace_id)?.projects.push(Project {
        id: id.clone(),
        name,
        ..Default::default()
    });
    Ok(id)
}

pub fn rename_project(config: &mut AppConfig, id: &str, name: &str) -> AppResult<()> {
    let name = clean_name(name)?;
    project_mut(config, id)?.name = name;
    Ok(())
}

pub fn set_project_collapsed(config: &mut AppConfig, id: &str, collapsed: bool) -> AppResult<()> {
    project_mut(config, id)?.collapsed = collapsed;
    Ok(())
}

/// Returns the blocks that went with it, so their programs can be ended.
pub fn delete_project(config: &mut AppConfig, id: &str) -> AppResult<Vec<String>> {
    let ws = workspace_of_project(config, id)?;
    let at = ws.projects.iter().position(|p| p.id == id).unwrap();
    let removed = ws.projects.remove(at);
    let gone = block_ids(std::slice::from_ref(&removed));
    close_panes(ws, &gone);
    if ws.active_block_id.as_ref().is_some_and(|b| gone.contains(b)) {
        ws.active_block_id = None;
    }
    Ok(gone)
}

/// Put the project just before `before` (a project of the same workspace),
/// or last when there is none.
pub fn move_project(config: &mut AppConfig, id: &str, before: Option<&str>) -> AppResult<()> {
    let ws = workspace_of_project(config, id)?;
    if before == Some(id) {
        return Ok(());
    }
    if let Some(b) = before {
        if !ws.projects.iter().any(|p| p.id == b) {
            return Err(AppError::invalid("專案區塊只能在同一個 workspace 內調整順序"));
        }
    }
    let at = ws.projects.iter().position(|p| p.id == id).unwrap();
    let project = ws.projects.remove(at);
    let to = before
        .and_then(|b| ws.projects.iter().position(|p| p.id == b))
        .unwrap_or(ws.projects.len());
    ws.projects.insert(to, project);
    Ok(())
}

// ---- Blocks ----

/// Only a CLI block has a command; the others keep none.
fn clean_command(kind: &str, command: &str) -> AppResult<String> {
    if kind == KIND_CLI {
        launch::check_command(command)
    } else {
        Ok(String::new())
    }
}

/// Only a whiteboard has a file; the others keep none.
fn clean_file(kind: &str, file: &str) -> AppResult<String> {
    if kind == KIND_WHITEBOARD {
        board::file_name(file)
    } else {
        Ok(String::new())
    }
}

fn check_kind(kind: &str) -> AppResult<()> {
    match kind {
        KIND_CLI | KIND_DIRECTORY | KIND_WHITEBOARD | KIND_WINDOWS | KIND_SPLIT | KIND_CHANGES => Ok(()),
        _ => Err(AppError::invalid("未知的工作區塊類型")),
    }
}

/// The new block becomes the one its workspace shows.
pub fn create_block(
    config: &mut AppConfig,
    project_id: &str,
    name: &str,
    kind: &str,
    cwd: &str,
    command: &str,
    file: &str,
) -> AppResult<String> {
    check_kind(kind)?;
    let mut block = Block {
        id: new_id(),
        name: clean_name(name)?,
        kind: kind.to_string(),
        cwd: clean_cwd(kind, cwd)?,
        command: clean_command(kind, command)?,
        file: clean_file(kind, file)?,
        ..Default::default()
    };
    if kind == KIND_SPLIT {
        let (layout, cells, ratios) = LAYOUTS[0];
        block.layout = layout.to_string();
        block.cells = vec![String::new(); cells];
        block.ratios = ratios.to_vec();
    }
    let id = block.id.clone();
    let ws = workspace_of_project(config, project_id)?;
    let project = ws.projects.iter_mut().find(|p| p.id == project_id).unwrap();
    project.blocks.push(block);
    project.collapsed = false;
    ws.active_block_id = Some(id.clone());
    Ok(id)
}

pub fn update_block(
    config: &mut AppConfig,
    id: &str,
    name: &str,
    cwd: &str,
    command: &str,
    file: &str,
) -> AppResult<()> {
    let name = clean_name(name)?;
    let block = block_mut(config, id)?;
    let cwd = clean_cwd(&block.kind, cwd)?;
    let command = clean_command(&block.kind, command)?;
    block.file = clean_file(&block.kind, file)?;
    block.name = name;
    // A conversation belongs to the folder it was held in.
    if block.cwd != cwd {
        block.resume.clear();
    }
    block.cwd = cwd;
    block.command = command;
    Ok(())
}

/// Keep the command a CLI block's program gave for going on with its
/// conversation; empty forgets it.
pub fn set_block_resume(config: &mut AppConfig, id: &str, resume: &str) -> AppResult<()> {
    let block = block_mut(config, id)?;
    let resume = resume.trim();
    if block.kind != KIND_CLI || !(resume.is_empty() || crate::launch::is_resume(resume)) {
        return Err(AppError::invalid("這不是接續對話的指令"));
    }
    block.resume = resume.to_string();
    Ok(())
}

/// Which system prompt the block's agent is started with; empty for none.
/// Only a CLI block has one; the others keep none.
pub fn set_block_prompt(config: &mut AppConfig, id: &str, prompt: &str) -> AppResult<()> {
    let block = block_mut(config, id)?;
    block.prompt = match prompt.trim() {
        name if block.kind == KIND_CLI && !name.is_empty() => crate::prompts::check_name(name)?,
        _ => String::new(),
    };
    Ok(())
}

/// Keep which text the block's conversation goes by; empty for none.
pub fn set_block_prompt_held(config: &mut AppConfig, id: &str, mark: &str) -> AppResult<()> {
    let block = block_mut(config, id)?;
    if block.kind != KIND_CLI || mark.len() > 16 || !mark.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::invalid("這不是系統提示詞的記號"));
    }
    block.prompt_held = mark.to_string();
    Ok(())
}

/// A system prompt has another name: the blocks that use it go on using it.
pub fn rename_prompt(config: &mut AppConfig, from: &str, to: &str) {
    let blocks = config.workspaces.iter_mut().flat_map(|w| w.projects.iter_mut()).flat_map(|p| p.blocks.iter_mut());
    for block in blocks.filter(|b| b.prompt == from) {
        block.prompt = to.to_string();
    }
}

pub fn delete_block(config: &mut AppConfig, id: &str) -> AppResult<()> {
    let ws = workspace_of_block(config, id)?;
    for project in &mut ws.projects {
        project.blocks.retain(|b| b.id != id);
    }
    close_panes(ws, &[id.to_string()]);
    if ws.active_block_id.as_deref() == Some(id) {
        ws.active_block_id = None;
    }
    Ok(())
}

/// Blocks that are gone are no longer shown on any windows block.
fn close_panes(ws: &mut Workspace, gone: &[String]) {
    for block in ws.projects.iter_mut().flat_map(|p| p.blocks.iter_mut()) {
        block.panes.retain(|pane| !gone.contains(&pane.block_id));
        for cell in block.cells.iter_mut().filter(|cell| gone.contains(cell)) {
            cell.clear();
        }
    }
}

/// The ways a split block divides its area: the name, how many cells, and
/// where its lines start out (in thousandths). The first is what a new block has.
const LAYOUTS: &[(&str, usize, &[i32])] = &[
    ("halves", 2, &[500]),
    ("wide-left", 2, &[667]),
    ("thirds", 3, &[333, 667]),
    ("left-two", 3, &[500, 500]),
    ("quad", 4, &[500, 500]),
    ("rows", 2, &[500]),
];

/// How near an edge a line between cells can be put, in thousandths.
const RATIO: (i32, i32) = (150, 850);
/// The least two lines dividing the same side keep between them.
const RATIO_GAP: i32 = 150;

/// Set how a split block divides its area and what each cell shows: another
/// block of the same workspace, once, or nothing. Cells beyond the layout's
/// are dropped; missing ones are empty.
pub fn set_split(config: &mut AppConfig, id: &str, layout: &str, cells: &[String], ratios: &[i32]) -> AppResult<()> {
    let &(name, count, defaults) = LAYOUTS
        .iter()
        .find(|(name, _, _)| *name == layout)
        .ok_or_else(|| AppError::invalid("未知的版型"))?;
    let ws = workspace_of_block(config, id)?;
    let mut clean: Vec<String> = Vec::new();
    for cell in cells.iter().take(count) {
        if !cell.is_empty() {
            let shown = ws
                .projects
                .iter()
                .flat_map(|p| p.blocks.iter())
                .find(|b| b.id == *cell)
                .ok_or_else(|| AppError::invalid("格子只能顯示同一個 workspace 裡的工作區塊"))?;
            if shown.kind == KIND_WINDOWS || shown.kind == KIND_SPLIT {
                return Err(AppError::invalid("多視窗與監控板不能放進格子"));
            }
            if clean.contains(cell) {
                return Err(AppError::invalid("同一個工作區塊只能佔一格"));
            }
        }
        clean.push(cell.clone());
    }
    clean.resize(count, String::new());
    let mut lines: Vec<i32> = defaults
        .iter()
        .enumerate()
        .map(|(i, default)| ratios.get(i).copied().unwrap_or(*default).clamp(RATIO.0, RATIO.1))
        .collect();
    // Three columns: the second line stays to the right of the first.
    if name == "thirds" {
        lines[0] = lines[0].min(RATIO.1 - RATIO_GAP);
        lines[1] = lines[1].max(lines[0] + RATIO_GAP);
    }
    let block = block_mut(config, id)?;
    if block.kind != KIND_SPLIT {
        return Err(AppError::invalid("這個工作區塊不是多視窗"));
    }
    block.layout = name.to_string();
    block.cells = clean;
    block.ratios = lines;
    Ok(())
}

/// The smallest and largest a window can be, and how far from the start it can go.
const PANE_MIN: (i32, i32) = (260, 160);
const PANE_MAX: (i32, i32) = (6000, 4000);
const FAR: i32 = 1_000_000;

/// The least and most a windows block's surface can be shown at, in percent.
pub const ZOOM: (i32, i32) = (20, 150);

/// How large a windows block's surface is shown.
pub fn set_zoom(config: &mut AppConfig, id: &str, zoom: i32) -> AppResult<()> {
    let block = block_mut(config, id)?;
    if block.kind != KIND_WINDOWS {
        return Err(AppError::invalid("這個工作區塊不是監控板"));
    }
    block.zoom = zoom.clamp(ZOOM.0, ZOOM.1);
    Ok(())
}

/// Set the windows of a windows block (the one in front last) and where its
/// surface is. Each window shows another block of the same workspace, once.
pub fn set_panes(config: &mut AppConfig, id: &str, panes: &[Pane], pan_x: i32, pan_y: i32) -> AppResult<()> {
    let ws = workspace_of_block(config, id)?;
    let mut clean: Vec<Pane> = Vec::new();
    for pane in panes {
        let shown = ws
            .projects
            .iter()
            .flat_map(|p| p.blocks.iter())
            .find(|b| b.id == pane.block_id)
            .ok_or_else(|| AppError::invalid("視窗只能顯示同一個 workspace 裡的工作區塊"))?;
        if shown.kind == KIND_WINDOWS || shown.kind == KIND_SPLIT {
            return Err(AppError::invalid("多視窗與監控板不能放進監控板"));
        }
        if clean.iter().any(|p| p.block_id == pane.block_id) {
            return Err(AppError::invalid("同一個工作區塊只能有一個視窗"));
        }
        clean.push(Pane {
            block_id: pane.block_id.clone(),
            x: pane.x.clamp(-FAR, FAR),
            y: pane.y.clamp(-FAR, FAR),
            w: pane.w.clamp(PANE_MIN.0, PANE_MAX.0),
            h: pane.h.clamp(PANE_MIN.1, PANE_MAX.1),
        });
    }
    let block = block_mut(config, id)?;
    if block.kind != KIND_WINDOWS {
        return Err(AppError::invalid("這個工作區塊不是監控板"));
    }
    block.panes = clean;
    block.pan_x = pan_x.clamp(-FAR, FAR);
    block.pan_y = pan_y.clamp(-FAR, FAR);
    Ok(())
}

/// Put the block into `project_id` (of the same workspace) just before
/// `before`, or last when there is none.
pub fn move_block(
    config: &mut AppConfig,
    id: &str,
    project_id: &str,
    before: Option<&str>,
) -> AppResult<()> {
    let ws = workspace_of_block(config, id)?;
    if before == Some(id) {
        return Ok(());
    }
    let Some(target) = ws.projects.iter().position(|p| p.id == project_id) else {
        return Err(AppError::invalid("工作區塊只能在同一個 workspace 內搬移"));
    };
    if let Some(b) = before {
        if !ws.projects[target].blocks.iter().any(|x| x.id == b) {
            return Err(AppError::invalid("找不到要放在它之前的工作區塊"));
        }
    }
    let block = ws
        .projects
        .iter_mut()
        .find_map(|p| {
            let at = p.blocks.iter().position(|b| b.id == id)?;
            Some(p.blocks.remove(at))
        })
        .unwrap();
    let blocks = &mut ws.projects[target].blocks;
    let to = before
        .and_then(|b| blocks.iter().position(|x| x.id == b))
        .unwrap_or(blocks.len());
    blocks.insert(to, block);
    Ok(())
}

/// Remember which block a workspace shows; none for no block.
pub fn set_active_block(config: &mut AppConfig, workspace_id: &str, block_id: Option<&str>) -> AppResult<()> {
    let ws = workspace_mut(config, workspace_id)?;
    if let Some(b) = block_id {
        if !ws.projects.iter().any(|p| p.blocks.iter().any(|x| x.id == b)) {
            return Err(AppError::not_found("找不到工作區塊"));
        }
    }
    ws.active_block_id = block_id.map(str::to_string);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A workspace with two projects and a folder blocks can start in.
    fn setup() -> (AppConfig, String, String, String, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let mut c = AppConfig::default();
        let w = create_workspace(&mut c, "Work").unwrap();
        let p1 = create_project(&mut c, &w, "one").unwrap();
        let p2 = create_project(&mut c, &w, "two").unwrap();
        (c, w, p1, p2, dir)
    }

    fn cli(c: &mut AppConfig, project: &str, name: &str, dir: &tempfile::TempDir) -> String {
        create_block(c, project, name, "cli", &dir.path().to_string_lossy(), "", "").unwrap()
    }

    fn names(c: &AppConfig, project: &str) -> Vec<String> {
        c.workspaces
            .iter()
            .flat_map(|w| w.projects.iter())
            .find(|p| p.id == project)
            .unwrap()
            .blocks
            .iter()
            .map(|b| b.name.clone())
            .collect()
    }

    #[test]
    fn workspaces_are_created_renamed_and_deleted() {
        let mut c = AppConfig::default();
        let a = create_workspace(&mut c, "  A ").unwrap();
        assert_eq!(c.workspaces[0].name, "A");
        assert_eq!(c.active_workspace_id, Some(a.clone()));
        assert_eq!(create_workspace(&mut c, "   ").unwrap_err().kind, "invalid");
        let b = create_workspace(&mut c, "B").unwrap();
        let d = create_workspace(&mut c, "D").unwrap();
        rename_workspace(&mut c, &b, "Bee").unwrap();
        assert_eq!(c.workspaces[1].name, "Bee");
        assert_eq!(rename_workspace(&mut c, &b, "").unwrap_err().kind, "invalid");

        // Deleting the one shown moves on to its neighbour.
        set_active_workspace(&mut c, &b).unwrap();
        delete_workspace(&mut c, &b).unwrap();
        assert_eq!(c.active_workspace_id, Some(d.clone()));
        delete_workspace(&mut c, &d).unwrap();
        assert_eq!(c.active_workspace_id, Some(a.clone()));
        delete_workspace(&mut c, &a).unwrap();
        assert_eq!(c.active_workspace_id, None);
        assert_eq!(delete_workspace(&mut c, &a).unwrap_err().kind, "not_found");
        assert_eq!(set_active_workspace(&mut c, &a).unwrap_err().kind, "not_found");
    }

    #[test]
    fn a_block_uses_a_system_prompt_by_name() {
        let (mut c, _w, p1, p2, dir) = setup();
        let (a, b, other) = (cli(&mut c, &p1, "a", &dir), cli(&mut c, &p2, "b", &dir), cli(&mut c, &p2, "c", &dir));
        set_block_prompt(&mut c, &a, " 小步提交 ").unwrap();
        set_block_prompt(&mut c, &b, "小步提交").unwrap();
        set_block_prompt(&mut c, &other, "別的").unwrap();
        assert_eq!(set_block_prompt(&mut c, &a, "a/b").unwrap_err().kind, "invalid");
        rename_prompt(&mut c, "小步提交", "小步");
        let of = |c: &AppConfig, id: &str| block(c, id).unwrap().prompt;
        assert_eq!((of(&c, &a), of(&c, &b), of(&c, &other)), ("小步".into(), "小步".into(), "別的".into()));
        // Changing the block's other settings leaves it.
        update_block(&mut c, &a, "a2", &dir.path().to_string_lossy(), "claude", "").unwrap();
        assert_eq!(of(&c, &a), "小步");
        set_block_prompt(&mut c, &a, "").unwrap();
        assert_eq!(of(&c, &a), "");
        // Only a block that runs a program has one.
        let files = create_block(&mut c, &p1, "f", "directory", &dir.path().to_string_lossy(), "", "").unwrap();
        set_block_prompt(&mut c, &files, "小步").unwrap();
        assert_eq!(of(&c, &files), "");
        set_block_prompt_held(&mut c, &a, "cbf29ce484222325").unwrap();
        assert_eq!(block(&c, &a).unwrap().prompt_held, "cbf29ce484222325");
        assert_eq!(set_block_prompt_held(&mut c, &a, "not a mark").unwrap_err().kind, "invalid");
        assert_eq!(set_block_prompt_held(&mut c, &files, "").unwrap_err().kind, "invalid");
        // Settings from before there were prompts still load.
        let old: crate::models::Block = serde_json::from_str(r#"{"id":"x","kind":"cli"}"#).unwrap();
        assert_eq!((old.prompt, old.prompt_held), (String::new(), String::new()));
    }

    #[test]
    fn a_new_block_is_checked_and_becomes_the_one_shown() {
        let (mut c, _w, p1, _p2, dir) = setup();
        let path = dir.path().to_string_lossy().to_string();
        set_project_collapsed(&mut c, &p1, true).unwrap();
        let with_slash = format!("{path}{}", std::path::MAIN_SEPARATOR);
        let id = create_block(&mut c, &p1, " term ", "cli", &with_slash, "  claude --continue ", "").unwrap();
        let b = block(&c, &id).unwrap();
        assert_eq!((b.name.as_str(), b.cwd.as_str(), b.command.as_str()), ("term", path.as_str(), "claude --continue"));
        assert_eq!(c.workspaces[0].active_block_id, Some(id));
        // Its project opens up so the new block can be seen.
        assert!(!c.workspaces[0].projects[0].collapsed);

        let missing = dir.path().join("nope").to_string_lossy().to_string();
        for (name, kind, cwd, command) in [
            ("", "cli", path.as_str(), ""),
            ("x", "cli", missing.as_str(), ""),
            ("x", "cli", "", ""),
            ("x", "cli", path.as_str(), "two\nlines"),
            ("x", "directory", missing.as_str(), ""),
            ("x", "video", path.as_str(), ""),
        ] {
            assert_eq!(create_block(&mut c, &p1, name, kind, cwd, command, "").unwrap_err().kind, "invalid");
        }
        assert_eq!(create_block(&mut c, "nope", "x", "cli", &path, "", "").unwrap_err().kind, "not_found");
        assert_eq!(names(&c, &p1), ["term"]);
    }

    #[test]
    fn a_whiteboard_block_has_a_folder_and_a_file_name() {
        let (mut c, _w, p1, _p2, dir) = setup();
        let path = dir.path().to_string_lossy().to_string();
        let id = create_block(&mut c, &p1, "ideas", "whiteboard", &path, "claude", " 點子 ").unwrap();
        let b = block(&c, &id).unwrap();
        assert_eq!(
            (b.kind.as_str(), b.cwd.as_str(), b.command.as_str(), b.file.as_str()),
            ("whiteboard", path.as_str(), "", "點子.excalidraw")
        );
        update_block(&mut c, &id, "ideas", &path, "", "plan.excalidraw").unwrap();
        assert_eq!(block(&c, &id).unwrap().file, "plan.excalidraw");
        for bad in ["", "a/b", "x."] {
            assert_eq!(update_block(&mut c, &id, "ideas", &path, "", bad).unwrap_err().kind, "invalid");
            assert_eq!(create_block(&mut c, &p1, "x", "whiteboard", &path, "", bad).unwrap_err().kind, "invalid");
        }
        assert_eq!(block(&c, &id).unwrap().file, "plan.excalidraw");
        // The other kinds keep no file name.
        let cli_id = create_block(&mut c, &p1, "t", "cli", &path, "", "x.excalidraw").unwrap();
        assert_eq!(block(&c, &cli_id).unwrap().file, "");
    }

    #[test]
    fn a_directory_block_has_a_folder_and_no_command() {
        let (mut c, _w, p1, _p2, dir) = setup();
        let path = dir.path().to_string_lossy().to_string();
        let id = create_block(&mut c, &p1, "files", "directory", &path, "claude", "").unwrap();
        let b = block(&c, &id).unwrap();
        assert_eq!((b.kind.as_str(), b.cwd.as_str(), b.command.as_str()), ("directory", path.as_str(), ""));
        assert_eq!(c.workspaces[0].active_block_id, Some(id.clone()));

        let other = tempfile::tempdir().unwrap();
        let other_path = other.path().to_string_lossy().to_string();
        update_block(&mut c, &id, "docs", &other_path, "two\nlines", "").unwrap();
        let b = block(&c, &id).unwrap();
        assert_eq!((b.name.as_str(), b.cwd.as_str(), b.command.as_str()), ("docs", other_path.as_str(), ""));
    }

    #[test]
    fn a_split_block_shows_other_blocks_in_its_cells() {
        let (mut c, _w, p1, p2, dir) = setup();
        let a = cli(&mut c, &p1, "a", &dir);
        let b = cli(&mut c, &p2, "b", &dir);
        let d = cli(&mut c, &p2, "d", &dir);
        let board = create_block(&mut c, &p1, "watch", "windows", "", "", "").unwrap();
        // It needs no folder, and starts as two empty halves.
        let split = create_block(&mut c, &p1, "work", "split", " ", "x", "y").unwrap();
        let made = block(&c, &split).unwrap();
        assert_eq!((made.cwd.as_str(), made.layout.as_str(), made.cells.len(), made.ratios.clone()), ("", "halves", 2, vec![500]));

        let cells = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        set_split(&mut c, &split, "quad", &cells(&[&a, "", &b]), &[10, 990]).unwrap();
        let shown = block(&c, &split).unwrap();
        // Missing cells are empty, and lines keep away from the edges.
        assert_eq!((shown.layout.as_str(), shown.cells.clone(), shown.ratios.clone()), ("quad", cells(&[&a, "", &b, ""]), vec![150, 850]));

        // A layout with fewer cells drops the later ones; lines not given start where the layout has them.
        set_split(&mut c, &split, "wide-left", &cells(&[&a, &b, &d]), &[]).unwrap();
        let shown = block(&c, &split).unwrap();
        assert_eq!((shown.cells.clone(), shown.ratios.clone()), (cells(&[&a, &b]), vec![667]));
        // Three columns keep their lines in order and apart.
        set_split(&mut c, &split, "thirds", &cells(&[&a, &b, &d]), &[800, 200]).unwrap();
        assert_eq!(block(&c, &split).unwrap().ratios, vec![700, 850]);

        // Once each, of this workspace, and never a block that itself shows blocks.
        let other_ws = create_workspace(&mut c, "Other").unwrap();
        let other_p = create_project(&mut c, &other_ws, "p").unwrap();
        let far = cli(&mut c, &other_p, "far", &dir);
        for bad in [cells(&[&a, &a]), cells(&[&far]), cells(&["nope"]), cells(&[&board]), cells(&[&split])] {
            assert_eq!(set_split(&mut c, &split, "halves", &bad, &[]).unwrap_err().kind, "invalid");
        }
        assert_eq!(set_split(&mut c, &split, "spiral", &[], &[]).unwrap_err().kind, "invalid");
        assert_eq!(set_split(&mut c, &a, "halves", &[], &[]).unwrap_err().kind, "invalid");
        assert_eq!(set_split(&mut c, &board, "halves", &[], &[]).unwrap_err().kind, "invalid");
        // Nor is it shown on a monitoring board.
        assert_eq!(set_panes(&mut c, &board, &[pane(&split, 0, 300)], 0, 0).unwrap_err().kind, "invalid");
        assert_eq!(block(&c, &split).unwrap().cells, cells(&[&a, &b, &d]));

        // A block that is deleted leaves its cell empty; the others stay where they are.
        delete_block(&mut c, &b).unwrap();
        assert_eq!(block(&c, &split).unwrap().cells, cells(&[&a, "", &d]));
        delete_project(&mut c, &p2).unwrap();
        assert_eq!(block(&c, &split).unwrap().cells, cells(&[&a, "", ""]));
    }

    fn pane(block: &str, x: i32, w: i32) -> Pane {
        Pane { block_id: block.to_string(), x, y: 10, w, h: 300 }
    }

    #[test]
    fn a_windows_block_shows_other_blocks_of_its_workspace() {
        let (mut c, _w, p1, p2, dir) = setup();
        let a = cli(&mut c, &p1, "a", &dir);
        let b = cli(&mut c, &p2, "b", &dir);
        // It needs no folder, and keeps none.
        let board = create_block(&mut c, &p1, "all", "windows", "  ", "x", "y").unwrap();
        let made = block(&c, &board).unwrap();
        assert_eq!((made.cwd.as_str(), made.command.as_str(), made.file.as_str()), ("", "", ""));
        update_block(&mut c, &board, "both", "", "", "").unwrap();
        assert_eq!(block(&c, &board).unwrap().name, "both");

        // Sizes are kept within reason; the order is kept as given.
        set_panes(&mut c, &board, &[pane(&a, 5, 10), pane(&b, -40, 99_999)], 7, -9).unwrap();
        let shown = block(&c, &board).unwrap();
        assert_eq!(shown.panes, vec![pane(&a, 5, PANE_MIN.0), pane(&b, -40, PANE_MAX.0)]);
        assert_eq!((shown.pan_x, shown.pan_y), (7, -9));

        // How large it is shown is kept within reason too.
        set_zoom(&mut c, &board, 50).unwrap();
        assert_eq!(block(&c, &board).unwrap().zoom, 50);
        set_zoom(&mut c, &board, 1).unwrap();
        assert_eq!(block(&c, &board).unwrap().zoom, ZOOM.0);
        assert_eq!(set_zoom(&mut c, &a, 50).unwrap_err().kind, "invalid");

        // Not twice, not itself or another of its kind, not a stranger, and only on a windows block.
        let other = create_block(&mut c, &p2, "more", "windows", "", "", "").unwrap();
        assert_eq!(set_panes(&mut c, &board, &[pane(&a, 0, 300), pane(&a, 0, 300)], 0, 0).unwrap_err().kind, "invalid");
        assert_eq!(set_panes(&mut c, &board, &[pane(&other, 0, 300)], 0, 0).unwrap_err().kind, "invalid");
        assert_eq!(set_panes(&mut c, &board, &[pane("nope", 0, 300)], 0, 0).unwrap_err().kind, "invalid");
        assert_eq!(set_panes(&mut c, &a, &[], 0, 0).unwrap_err().kind, "invalid");
        let w2 = create_workspace(&mut c, "Else").unwrap();
        let p3 = create_project(&mut c, &w2, "three").unwrap();
        let far = cli(&mut c, &p3, "far", &dir);
        assert_eq!(set_panes(&mut c, &board, &[pane(&far, 0, 300)], 0, 0).unwrap_err().kind, "invalid");
        assert_eq!(block(&c, &board).unwrap().panes.len(), 2);

        // A block that is deleted, alone or with its project, loses its window.
        delete_block(&mut c, &a).unwrap();
        assert_eq!(block(&c, &board).unwrap().panes, vec![pane(&b, -40, PANE_MAX.0)]);
        delete_project(&mut c, &p2).unwrap();
        assert!(block(&c, &board).unwrap().panes.is_empty());
    }

    #[test]
    fn a_block_can_be_changed_and_deleted() {
        let (mut c, _w, p1, _p2, dir) = setup();
        let a = cli(&mut c, &p1, "a", &dir);
        let b = cli(&mut c, &p1, "b", &dir);
        let other = tempfile::tempdir().unwrap();
        let other_path = other.path().to_string_lossy().to_string();
        update_block(&mut c, &a, "alpha", &other_path, "node x.js", "").unwrap();
        let got = block(&c, &a).unwrap();
        assert_eq!((got.name.as_str(), got.cwd.as_str(), got.command.as_str()), ("alpha", other_path.as_str(), "node x.js"));
        assert_eq!(update_block(&mut c, &a, "", &other_path, "", "").unwrap_err().kind, "invalid");
        assert_eq!(update_block(&mut c, "nope", "x", &other_path, "", "").unwrap_err().kind, "not_found");

        // Deleting a block that is not the one shown leaves the choice alone.
        assert_eq!(c.workspaces[0].active_block_id, Some(b.clone()));
        delete_block(&mut c, &a).unwrap();
        assert_eq!(c.workspaces[0].active_block_id, Some(b.clone()));
        delete_block(&mut c, &b).unwrap();
        assert_eq!(c.workspaces[0].active_block_id, None);
        assert!(names(&c, &p1).is_empty());
        assert_eq!(delete_block(&mut c, &b).unwrap_err().kind, "not_found");
    }

    #[test]
    fn blocks_move_within_and_between_projects() {
        let (mut c, _w, p1, p2, dir) = setup();
        let a = cli(&mut c, &p1, "a", &dir);
        let b = cli(&mut c, &p1, "b", &dir);
        let d = cli(&mut c, &p1, "d", &dir);
        let x = cli(&mut c, &p2, "x", &dir);

        move_block(&mut c, &d, &p1, Some(&a)).unwrap();
        assert_eq!(names(&c, &p1), ["d", "a", "b"]);
        move_block(&mut c, &d, &p1, None).unwrap();
        assert_eq!(names(&c, &p1), ["a", "b", "d"]);
        // Onto itself, or to where it already is: nothing changes.
        move_block(&mut c, &b, &p1, Some(&b)).unwrap();
        move_block(&mut c, &b, &p1, Some(&d)).unwrap();
        assert_eq!(names(&c, &p1), ["a", "b", "d"]);

        move_block(&mut c, &b, &p2, Some(&x)).unwrap();
        assert_eq!((names(&c, &p1), names(&c, &p2)), (vec!["a".into(), "d".into()], vec!["b".to_string(), "x".into()]));
        move_block(&mut c, &a, &p2, None).unwrap();
        assert_eq!(names(&c, &p2), ["b", "x", "a"]);

        // Not before a block of another project, and not out of the workspace.
        assert_eq!(move_block(&mut c, &a, &p1, Some(&x)).unwrap_err().kind, "invalid");
        let w2 = create_workspace(&mut c, "Other").unwrap();
        let far = create_project(&mut c, &w2, "far").unwrap();
        assert_eq!(move_block(&mut c, &a, &far, None).unwrap_err().kind, "invalid");
        assert_eq!(move_block(&mut c, "nope", &p1, None).unwrap_err().kind, "not_found");
        assert_eq!(names(&c, &p2), ["b", "x", "a"]);
    }

    #[test]
    fn projects_are_reordered_and_deleted_with_their_blocks() {
        let (mut c, w, p1, p2, dir) = setup();
        let p3 = create_project(&mut c, &w, "three").unwrap();
        let order = |c: &AppConfig| c.workspaces[0].projects.iter().map(|p| p.name.clone()).collect::<Vec<_>>();
        move_project(&mut c, &p3, Some(&p1)).unwrap();
        assert_eq!(order(&c), ["three", "one", "two"]);
        move_project(&mut c, &p3, None).unwrap();
        assert_eq!(order(&c), ["one", "two", "three"]);
        move_project(&mut c, &p2, Some(&p2)).unwrap();
        assert_eq!(order(&c), ["one", "two", "three"]);
        let w2 = create_workspace(&mut c, "Other").unwrap();
        let far = create_project(&mut c, &w2, "far").unwrap();
        assert_eq!(move_project(&mut c, &p1, Some(&far)).unwrap_err().kind, "invalid");

        rename_project(&mut c, &p1, "uno").unwrap();
        assert_eq!(rename_project(&mut c, &p1, " ").unwrap_err().kind, "invalid");
        let a = cli(&mut c, &p1, "a", &dir);
        let b = cli(&mut c, &p2, "b", &dir);
        assert_eq!(c.workspaces[0].active_block_id, Some(b.clone()));
        // Deleting another project leaves the shown block alone.
        assert_eq!(delete_project(&mut c, &p1).unwrap(), [a]);
        assert_eq!(c.workspaces[0].active_block_id, Some(b.clone()));
        assert_eq!(delete_project(&mut c, &p2).unwrap(), [b]);
        assert_eq!(c.workspaces[0].active_block_id, None);
        assert_eq!(order(&c), ["three"]);
        assert_eq!(delete_project(&mut c, &p2).unwrap_err().kind, "not_found");
    }

    #[test]
    fn the_shown_block_must_belong_to_the_workspace() {
        let (mut c, w, p1, _p2, dir) = setup();
        let a = cli(&mut c, &p1, "a", &dir);
        let w2 = create_workspace(&mut c, "Other").unwrap();
        assert_eq!(set_active_block(&mut c, &w2, Some(&a)).unwrap_err().kind, "not_found");
        set_active_block(&mut c, &w, None).unwrap();
        assert_eq!(c.workspaces[0].active_block_id, None);
        set_active_block(&mut c, &w, Some(&a)).unwrap();
        assert_eq!(c.workspaces[0].active_block_id, Some(a.clone()));
        // Deleting the workspace reports its blocks.
        assert_eq!(delete_workspace(&mut c, &w).unwrap(), [a]);
    }

    #[test]
    fn save_and_load_round_trip() {
        let (mut c, _w, p1, _p2, dir) = setup();
        cli(&mut c, &p1, "a", &dir);
        let file = dir.path().join("sub").join(FILE_NAME);
        save(&file, &c).unwrap();
        assert_eq!(load(&file), (c, None));
        // No temporary file is left behind.
        let left: Vec<_> = std::fs::read_dir(file.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, [std::ffi::OsString::from(FILE_NAME)]);
    }

    #[test]
    fn a_file_from_a_later_version_still_loads() {
        let text = r#"{"workspaces":[{"id":"w","name":"n","future":1,"projects":[{"id":"p","name":"q","blocks":[{"id":"b","name":"board","kind":"whiteboard","file":"x"}]}]}],"newSetting":true}"#;
        let c: AppConfig = serde_json::from_str(text).unwrap();
        assert_eq!(c.workspaces[0].projects[0].blocks[0].kind, "whiteboard");
    }

    #[test]
    fn a_missing_file_gives_an_empty_setup() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(&dir.path().join(FILE_NAME)), (AppConfig::default(), None));
    }

    #[test]
    fn a_file_that_cannot_be_read_is_kept_aside() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        std::fs::write(&file, "{not json").unwrap();
        let (config, kept) = load(&file);
        assert_eq!(config, AppConfig::default());
        let kept = kept.unwrap();
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), "{not json");
        // Saving the empty setup afterwards does not touch the copy.
        save(&file, &config).unwrap();
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), "{not json");
    }

    #[test]
    fn settings_go_where_the_override_says() {
        let system = || Some(PathBuf::from("system"));
        assert_eq!(settings_dir(None, system), Some("system".into()));
        assert_eq!(settings_dir(Some("".into()), system), Some("system".into()));
        assert_eq!(settings_dir(Some("over".into()), system), Some("over".into()));
    }

    #[test]
    fn a_drive_root_keeps_its_separator() {
        if cfg!(windows) {
            assert_eq!(clean_cwd("cli", "C:\\").unwrap(), "C:\\");
        } else {
            assert_eq!(clean_cwd("cli", "/").unwrap(), "/");
        }
    }
}
