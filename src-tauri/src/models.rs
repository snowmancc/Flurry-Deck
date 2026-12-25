use serde::{Deserialize, Serialize};

/// The kinds of block that can be created for now. Kinds are kept as text so
/// that a file written by a later version, with kinds this one does not know,
/// still loads.
pub const KIND_CLI: &str = "cli";
pub const KIND_DIRECTORY: &str = "directory";
pub const KIND_WHITEBOARD: &str = "whiteboard";
/// A surface on which other blocks of the workspace are shown as windows, to
/// be watched (the "monitoring board"). The word is the one already in
/// people's settings from when it was the only kind of its sort.
pub const KIND_WINDOWS: &str = "windows";
/// The main area divided into cells, each showing another block of the
/// workspace to be worked in.
pub const KIND_SPLIT: &str = "split";
/// A folder's changes not yet committed, as git sees them; only to be read.
pub const KIND_CHANGES: &str = "changes";

/// One window on a windows block: which block it shows and where.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Pane {
    pub block_id: String,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Block {
    pub id: String,
    pub name: String,
    pub kind: String,
    /// CLI: the folder the program is started in. Directory: the folder shown.
    /// Whiteboard: the folder its file is kept in.
    pub cwd: String,
    /// CLI: the command to run; empty opens the system's command line.
    /// Always empty for the other kinds.
    pub command: String,
    /// Whiteboard: the name of its file in `cwd`. Empty for the other kinds.
    pub file: String,
    /// CLI: the command its program gave, when it last ended, for going on
    /// with the same conversation. Empty when it gave none.
    pub resume: String,
    /// CLI: the system prompt its agent is started with, by name; empty for none.
    pub prompt: String,
    /// CLI: which text (its mark) the block's conversation goes by. An agent
    /// holds on to the one a conversation began with, whatever it is started
    /// with later, until the conversation is compacted. Empty for none.
    pub prompt_held: String,
    /// Windows: its windows, the one in front last. Empty for the other kinds.
    pub panes: Vec<Pane>,
    /// Windows: how far the surface has been moved.
    pub pan_x: i32,
    pub pan_y: i32,
    /// Windows: how large the surface is shown, in percent. 0 means as it is (100).
    pub zoom: i32,
    /// Split: which division of the area is used. Empty for the other kinds.
    pub layout: String,
    /// Split: the block shown in each cell, in the layout's order; "" for an empty cell.
    pub cells: Vec<String>,
    /// Split: where the lines between cells are, in thousandths of the area.
    pub ratios: Vec<i32>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub collapsed: bool,
    pub blocks: Vec<Block>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub projects: Vec<Project>,
    /// The block shown when this workspace was last looked at.
    pub active_block_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub workspaces: Vec<Workspace>,
    pub active_workspace_id: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub block_id: String,
    pub cwd: String,
    /// The command the session was started with (empty: the command line).
    pub command: String,
    pub running: bool,
    /// Set once the program has ended, when the system reported a code.
    pub exit_code: Option<u32>,
    /// The mark of the system prompt it was started with; empty for none.
    pub prompt_mark: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct AppError {
    pub kind: &'static str,
    pub message: String,
}

impl AppError {
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }
    pub fn not_found(m: impl Into<String>) -> Self {
        Self::new("not_found", m)
    }
    pub fn invalid(m: impl Into<String>) -> Self {
        Self::new("invalid", m)
    }
    pub fn forbidden(m: impl Into<String>) -> Self {
        Self::new("forbidden", m)
    }
    pub fn io(e: impl std::fmt::Display) -> Self {
        Self::new("io", e.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
