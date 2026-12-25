import { Channel, invoke } from "@tauri-apps/api/core";

/** The kinds of block. */
/** "windows" is the monitoring board (its word from when it was the only kind that shows other blocks); "split" divides the area into cells. */
export type BlockKind = "cli" | "directory" | "whiteboard" | "windows" | "split" | "changes";

/** One window on a windows block: which block it shows and where on the surface. */
export interface Pane {
  blockId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Block {
  id: string;
  name: string;
  kind: BlockKind | string;
  /** CLI: the folder the program is started in. Directory: the folder shown. */
  cwd: string;
  /** CLI: the command to run; empty opens the system's command line. Empty for other kinds. */
  command: string;
  /** Whiteboard: the name of its file in `cwd`. Empty for other kinds. */
  file: string;
  /** CLI: the command its program gave, when it last ended, for going on with the same conversation. */
  resume: string;
  /** CLI: the system prompt its agent is started with, by name; empty for none. */
  prompt: string;
  /** CLI: the mark of the system prompt the block's conversation goes by; empty for none. */
  promptHeld: string;
  /** Windows: its windows, the one in front last. Empty for other kinds. */
  panes: Pane[];
  /** Windows: how far the surface has been moved. */
  panX: number;
  panY: number;
  /** Windows: how large the surface is shown, in percent. 0 means as it is (100). */
  zoom: number;
  /** Split: which division of the area is used. */
  layout: string;
  /** Split: the block shown in each cell, in the layout's order; "" for an empty cell. */
  cells: string[];
  /** Split: where the lines between cells are, in thousandths of the area. */
  ratios: number[];
}

export interface Project {
  id: string;
  name: string;
  collapsed: boolean;
  blocks: Block[];
}

export interface Workspace {
  id: string;
  name: string;
  projects: Project[];
  /** The block shown when this workspace was last looked at. */
  activeBlockId: string | null;
}

export interface AppConfig {
  workspaces: Workspace[];
  activeWorkspaceId: string | null;
}

export interface Startup {
  config: AppConfig;
  /** Set when the saved settings could not be read: where they were kept. */
  unreadableCopy: string | null;
}

export interface SessionInfo {
  id: string;
  blockId: string;
  cwd: string;
  /** The command the session was started with (empty: the command line). */
  command: string;
  running: boolean;
  exitCode: number | null;
  /** The mark of the system prompt it was started with; empty for none. */
  promptMark: string;
}

/** A system prompt: what an agent is told at every start, kept as a file of its own. */
export interface Prompt {
  name: string;
  text: string;
  /** Tells one text from another. */
  mark: string;
  /** Why it cannot be used as it is. */
  problem: string | null;
}

/** One thing in a folder of a directory block. */
export interface Entry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  /** Milliseconds since 1970; 0 when the system does not say. */
  modified: number;
}

/** What can be shown of a file: "binary" is not text, "large" is too big. */
export interface Preview {
  kind: "text" | "image" | "binary" | "large";
  text: string | null;
  mime: string | null;
  size: number;
  modified: number;
}

/** What other programs changed in the folder of the directory block on screen. */
export interface DirChanges {
  blockId: string;
  /** Too much to list: everything shown should be read again. */
  all: boolean;
  paths: string[];
}

/** One file of a changes block's list. */
export interface ChangedFile {
  /** From the block's folder, with forward slashes. */
  path: string;
  /** The whole path, as the system writes it. */
  full: string;
  /** Renamed: where it was, from the block's folder. */
  from: string | null;
  /** "untracked": new, and not yet in the repository. */
  kind: "modified" | "added" | "deleted" | "renamed" | "untracked";
  /** Lines added and removed; null when not known (binary, too large). */
  added: number | null;
  removed: number | null;
  binary: boolean;
  /** Its size now; 0 when deleted. */
  size: number;
  /** When it was last changed, in milliseconds since 1970; 0 when deleted. */
  modified: number;
}

/** A changes block's list, as it last was. */
export interface Listed {
  blockId: string;
  folder: string;
  /** "ok", or why there is no list. */
  state: "ok" | "no-git" | "not-repo" | "unsafe" | "missing" | "timeout" | "error";
  /** Why, in words; empty when "ok". */
  message: string;
  /** At most the first 500. */
  files: ChangedFile[];
  /** How many there are, listed or not. */
  total: number;
}

export interface DiffLine {
  kind: "hunk" | "add" | "del" | "same" | "note";
  text: string;
  old: number | null;
  new: number | null;
}

/** One file's differences: "none" when it no longer differs from the last commit. */
export interface Diff {
  kind: "text" | "binary" | "large" | "none";
  lines: DiffLine[];
  beforeSize: number | null;
  afterSize: number | null;
}

/** A whiteboard's file as it is on disk. */
/** One thing an agent said about itself, through its hooks. */
export interface AgentEvent {
  blockId: string;
  /** The terminal session it came from. */
  sessionId: string;
  state: "working" | "permission" | "question" | "done" | "error" | "idle";
  message: string;
  /** The command that goes on with this conversation, when the agent gave its id. */
  resume: string | null;
  /** The agent took up the system prompt it was started with (compacted, or a new conversation). */
  renewed: boolean;
}

/** How much of an allowance is used, 0 to 100, and when it starts afresh (seconds since 1970). */
export interface UsageLimit {
  percent: number;
  resetsAt: number | null;
}

/** How much an agent has used, as it tells its status line. What it did not say is null. */
export interface AgentUsage {
  blockId: string;
  /** The terminal session it came from. */
  sessionId: string;
  model: string;
  contextPercent: number | null;
  contextTokens: number | null;
  contextSize: number | null;
  costUsd: number | null;
  fiveHour: UsageLimit | null;
  sevenDay: UsageLimit | null;
}

export interface BoardFile {
  content: string;
  /** When the file was last changed, to notice other programs' changes. */
  mtime: number;
}

export type ErrorKind = "not_found" | "invalid" | "forbidden" | "conflict" | "io" | "prompt_gone";

export interface AppError {
  kind: ErrorKind;
  message: string;
}

export function isAppError(e: unknown): e is AppError {
  return typeof e === "object" && e !== null && "kind" in e && "message" in e;
}

export function errorMessage(e: unknown): string {
  if (isAppError(e)) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}

export const api = {
  getStartup: () => invoke<Startup>("get_startup"),

  createWorkspace: (name: string) => invoke<AppConfig>("create_workspace", { name }),
  renameWorkspace: (id: string, name: string) => invoke<AppConfig>("rename_workspace", { id, name }),
  /** Ends the programs of the workspace's blocks. */
  deleteWorkspace: (id: string) => invoke<AppConfig>("delete_workspace", { id }),
  setActiveWorkspace: (id: string) => invoke<AppConfig>("set_active_workspace", { id }),

  createProject: (workspaceId: string, name: string) =>
    invoke<AppConfig>("create_project", { workspaceId, name }),
  renameProject: (id: string, name: string) => invoke<AppConfig>("rename_project", { id, name }),
  setProjectCollapsed: (id: string, collapsed: boolean) =>
    invoke<AppConfig>("set_project_collapsed", { id, collapsed }),
  /** Ends the programs of the project's blocks. */
  deleteProject: (id: string) => invoke<AppConfig>("delete_project", { id }),
  /** Puts the project just before `before`, or last when null. */
  moveProject: (id: string, before: string | null) => invoke<AppConfig>("move_project", { id, before }),

  /** The new block becomes the one its workspace shows. */
  createBlock: (projectId: string, name: string, kind: BlockKind, cwd: string, command: string, file: string, prompt: string) =>
    invoke<AppConfig>("create_block", { projectId, name, kind, cwd, command, file, prompt }),
  /** Pointing a whiteboard at a file that is not there makes an empty one; an existing file is left as it is. */
  updateBlock: (id: string, name: string, cwd: string, command: string, file: string, prompt: string) =>
    invoke<AppConfig>("update_block", { id, name, cwd, command, file, prompt }),
  /** Ends the block's program. */
  deleteBlock: (id: string) => invoke<AppConfig>("delete_block", { id }),
  /** Puts the block into the project just before `before`, or last when null. */
  moveBlock: (id: string, projectId: string, before: string | null) =>
    invoke<AppConfig>("move_block", { id, projectId, before }),
  /** The windows of a windows block (the one in front last) and where its surface is. */
  /** How a split block divides its area, and what each cell shows. */
  setSplit: (id: string, layout: string, cells: string[], ratios: number[]) =>
    invoke<AppConfig>("set_split", { id, layout, cells, ratios }),
  setPanes: (id: string, panes: Pane[], panX: number, panY: number, zoom: number) =>
    invoke<AppConfig>("set_panes", { id, panes, panX, panY, zoom }),
  setActiveBlock: (workspaceId: string, blockId: string | null) =>
    invoke<AppConfig>("set_active_block", { workspaceId, blockId }),

  /**
   * Starts the block's program, or re-attaches to the one it is already
   * running (its earlier output is then replayed to `onOutput`).
   */
  blockSetResume: (id: string, resume: string) => invoke<AppConfig>("block_set_resume", { id, resume }),
  blockSetPromptHeld: (id: string, mark: string) => invoke<AppConfig>("block_set_prompt_held", { id, mark }),
  /** `withoutPrompt` leaves the block's system prompt out, this once. */
  sessionStart: (
    blockId: string,
    cols: number,
    rows: number,
    resume: boolean,
    withoutPrompt: boolean,
    onOutput: (data: Uint8Array) => void,
  ) => {
    const channel = new Channel<ArrayBuffer | number[]>();
    channel.onmessage = (data) => onOutput(new Uint8Array(data));
    return invoke<SessionInfo>("session_start", { blockId, cols, rows, resume, withoutPrompt, onOutput: channel });
  },
  sessionWrite: (id: string, data: string) => invoke<void>("session_write", { id, data }),
  sessionResize: (id: string, cols: number, rows: number) =>
    invoke<void>("session_resize", { id, cols, rows }),
  sessionKill: (id: string) => invoke<void>("session_kill", { id }),
  sessionList: () => invoke<SessionInfo[]>("session_list"),

  // System prompts.
  promptsList: () => invoke<Prompt[]>("prompts_list"),
  /** A new one (`original` null) or one changed; refused as a "conflict" when its text is no longer `expected` (null: whatever it is). */
  promptSave: (original: string | null, name: string, text: string, expected: string | null) =>
    invoke<AppConfig>("prompt_save", { original, name, text, expected }),
  /** To the system's recycle bin. */
  promptDelete: (name: string) => invoke<void>("prompt_delete", { name }),
  promptsReveal: () => invoke<void>("prompts_reveal"),

  // Directory blocks: every path must lie inside the block's folder.
  dirList: (blockId: string, path: string) => invoke<Entry[]>("dir_list", { blockId, path }),
  filePreview: (blockId: string, path: string) => invoke<Preview>("file_preview", { blockId, path }),
  fileImage: (blockId: string, path: string) => invoke<ArrayBuffer>("file_image", { blockId, path }),
  /** These four return the new path. Nothing is ever replaced. */
  fileCreate: (blockId: string, dir: string, name: string) => invoke<string>("file_create", { blockId, dir, name }),
  folderCreate: (blockId: string, dir: string, name: string) =>
    invoke<string>("folder_create", { blockId, dir, name }),
  entryRename: (blockId: string, path: string, name: string) =>
    invoke<string>("entry_rename", { blockId, path, name }),
  entryMove: (blockId: string, path: string, dir: string) => invoke<string>("entry_move", { blockId, path, dir }),
  /** To the system's recycle bin. */
  entryDelete: (blockId: string, path: string) => invoke<void>("entry_delete", { blockId, path }),
  /** With the program the system uses for it. */
  entryOpen: (blockId: string, path: string) => invoke<void>("entry_open", { blockId, path }),
  entryReveal: (blockId: string, path: string) => invoke<void>("entry_reveal", { blockId, path }),
  /** The picture on the clipboard: width, height, then its points; empty when there is none. */
  clipboardPicture: () => invoke<ArrayBuffer>("clipboard_picture"),
  /** Web and mail links only. */
  linkOpen: (url: string) => invoke<void>("link_open", { url }),
  /** Changes then arrive as "dir-changed" events; one folder is watched at a time. */
  dirWatch: (blockId: string) => invoke<void>("dir_watch", { blockId }),
  dirUnwatch: (blockId: string) => invoke<void>("dir_unwatch", { blockId }),

  // Changes blocks.
  /** Keeps the block's list up to date; lists then arrive as "changes-listed" events. Returns the last known. */
  changesWatch: (blockId: string) => invoke<Listed | null>("changes_watch", { blockId }),
  /** Look again now. */
  changesLook: (blockId: string) => invoke<void>("changes_look", { blockId }),
  changesDiff: (blockId: string, path: string, from: string | null) =>
    invoke<Diff>("changes_diff", { blockId, path, from }),
  /** What was seen when the user last said so, as it was kept; null when never. */
  changesSeenRead: (blockId: string) => invoke<string | null>("changes_seen_read", { blockId }),
  changesSeenWrite: (blockId: string, content: string) => invoke<void>("changes_seen_write", { blockId, content }),

  // Whiteboard blocks.
  boardRead: (blockId: string) => invoke<BoardFile>("board_read", { blockId }),
  /** When the file was last changed; null when it is not there. */
  boardStat: (blockId: string) => invoke<number | null>("board_stat", { blockId }),
  /**
   * Saves the drawing and returns the file's new change time. Refused as a
   * "conflict" when the file is not the one last seen (`expected`); null
   * writes regardless.
   */
  boardWrite: (blockId: string, content: string, expected: number | null) =>
    invoke<number>("board_write", { blockId, content, expected }),
  boardReveal: (blockId: string) => invoke<void>("board_reveal", { blockId }),
};
