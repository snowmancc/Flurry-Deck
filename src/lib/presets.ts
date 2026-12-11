/** Start commands offered when a CLI block is set up; any other can be typed. */
export interface Preset {
  label: string;
  command: string;
  hint: string;
}

export const PRESETS: Preset[] = [
  { label: "命令列", command: "", hint: "不執行任何指令，開啟系統的命令列" },
  { label: "Claude Code", command: "claude", hint: "直接進入 Claude Code，開新對話" },
  { label: "Claude Code（接續）", command: "claude --continue", hint: "接續這個目錄上次的對話" },
];

/** A short description of what a block runs, for its heading. */
export function commandLabel(command: string): string {
  return command.trim() === "" ? "命令列" : command.trim();
}

/** The last part of a path, for suggesting a block's name from its folder. */
export function folderName(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] ?? "";
}
