/** What a changes block decides about its files: how they are grouped and marked, and what was seen. */
import type { ChangedFile } from "./api";

/** The groups of the list, in the order shown: what is read first comes first. */
export type Group = "docs" | "config" | "code" | "other";

export const GROUPS: Array<{ group: Group; label: string }> = [
  { group: "docs", label: "文件" },
  { group: "config", label: "設定檔" },
  { group: "code", label: "程式" },
  { group: "other", label: "其他" },
];

const DOCS = new Set(["md", "markdown", "txt", "rst"]);
const CONFIG = new Set(["json", "jsonc", "toml", "yaml", "yml", "ini", "cfg", "conf", "xml", "lock", "properties"]);
const CONFIG_NAMES = new Set([".gitignore", ".gitattributes", ".editorconfig", "project.godot", "export_presets.cfg", ".npmrc"]);
const CODE = new Set([
  "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "gd", "cs", "py", "go", "java", "kt", "swift", "c", "cc", "cpp", "h", "hpp",
  "css", "scss", "html", "vue", "svelte", "sh", "ps1", "bat", "cmd", "lua", "rb", "php", "sql", "gdshader", "shader", "glsl", "hlsl",
]);

/** The last part of a path. */
export function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function groupOf(path: string): Group {
  const name = baseName(path).toLowerCase();
  const ext = extension(name);
  if (DOCS.has(ext)) return "docs";
  if (CONFIG.has(ext) || CONFIG_NAMES.has(name) || name === ".env" || name.startsWith(".env.")) return "config";
  if (CODE.has(ext)) return "code";
  return "other";
}

const SECRET_EXTENSIONS = new Set(["pem", "key", "p12", "pfx", "keystore", "jks"]);

/**
 * Whether the name looks like it may hold secrets. Only the name is looked
 * at, never what is in the file: some will be marked that hold none.
 */
export function isSensitive(path: string): boolean {
  const name = baseName(path).toLowerCase();
  if (name === ".env" || name.startsWith(".env.")) return true;
  if (SECRET_EXTENSIONS.has(extension(name))) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.|$)/.test(name)) return true;
  return /secret|credential|token/.test(name);
}

/** From this size a file is marked as large. */
export const LARGE = 1024 * 1024;

export function isLarge(file: ChangedFile): boolean {
  return file.size >= LARGE;
}

/** The list in its groups, each in the order of the paths. */
export function grouped(files: ChangedFile[]): Array<{ group: Group; label: string; files: ChangedFile[] }> {
  return GROUPS.map(({ group, label }) => ({
    group,
    label,
    files: files.filter((f) => groupOf(f.path) === group).sort((a, b) => a.path.localeCompare(b.path)),
  })).filter((g) => g.files.length > 0);
}

/** What is kept of a file when the user says they have seen everything. */
export interface SeenMark {
  kind: string;
  size: number;
  modified: number;
}

export type Seen = Record<string, SeenMark>;

/** What is kept when the user says they have seen everything: when, and the files as they were. */
export interface SeenRecord {
  /** Milliseconds since 1970; null when kept by a version that did not say. */
  at: number | null;
  files: Seen;
}

export function seenNow(files: ChangedFile[]): Seen {
  const seen: Seen = {};
  for (const f of files) seen[f.path] = { kind: f.kind, size: f.size, modified: f.modified };
  return seen;
}

/**
 * Whether the file came, or changed again, after the user last said they had
 * seen everything. Before they ever have, nothing is new.
 */
export function isNew(file: ChangedFile, seen: Seen | null): boolean {
  if (!seen) return false;
  const was = seen[file.path];
  return !was || was.kind !== file.kind || was.size !== file.size || was.modified !== file.modified;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What was kept, if it can be read: anything else counts as never. */
export function readSeen(text: string | null): SeenRecord | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!isObject(value)) return null;
    // Kept with when it was; the first version kept the files alone.
    const record = isObject(value.files) && !("kind" in value.files);
    const at = record && typeof value.at === "number" ? value.at : null;
    const files = (record ? value.files : value) as Record<string, unknown>;
    const seen: Seen = {};
    for (const [path, mark] of Object.entries(files)) {
      const m = mark as Partial<SeenMark> | null;
      if (m && typeof m.kind === "string" && typeof m.size === "number" && typeof m.modified === "number") {
        seen[path] = { kind: m.kind, size: m.size, modified: m.modified };
      }
    }
    return { at, files: seen };
  } catch {
    return null;
  }
}

/** When everything was last seen, as said beside the button: the time, with the day when not today. */
export function seenAtLabel(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const n = new Date(now);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const today = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return today ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

function same(a: string, b: string): boolean {
  return a.replace(/\//g, "\\").toLowerCase() === b.replace(/\//g, "\\").toLowerCase();
}

/**
 * A file's path as it is typed for a program started in `cwd`: from there
 * when it is inside, whole otherwise; in quotes when it has a space.
 */
export function typedPath(full: string, cwd: string): string {
  const path = full.replace(/\//g, "\\");
  const base = cwd.replace(/\//g, "\\").replace(/\\+$/, "");
  let shown = path;
  if (base && path.length > base.length + 1 && same(path.slice(0, base.length), base) && path[base.length] === "\\") {
    shown = path.slice(base.length + 1);
  }
  return /\s/.test(shown) ? `"${shown}"` : shown;
}

/** The paths and the user's words, as one line for the program's input. */
export function pathsLine(files: ChangedFile[], cwd: string, words: string): string {
  const paths = files.map((f) => typedPath(f.full, cwd)).join(" ");
  return words ? `${paths} ${words}` : paths;
}

export const KIND_LABEL: Record<ChangedFile["kind"], string> = {
  modified: "修改",
  added: "新增",
  deleted: "刪除",
  renamed: "改名",
  untracked: "未追蹤",
};
