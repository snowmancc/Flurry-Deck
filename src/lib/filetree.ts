/** Paths and rows of a directory block's file tree. Windows paths: case does not tell names apart. */
import type { Entry } from "./api";

/** A form of the path for comparing: one spelling of separators and case, no trailing separator. */
export function norm(path: string): string {
  const flat = path.replace(/\//g, "\\").toLowerCase();
  // A drive's root keeps its separator.
  return /^[a-z]:\\+$/.test(flat) ? flat.slice(0, 3) : flat.replace(/\\+$/, "");
}

export function samePath(a: string, b: string): boolean {
  return norm(a) === norm(b);
}

/** The folder a path is in. */
export function parentOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const at = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (at < 0) return trimmed;
  const parent = trimmed.slice(0, at);
  return /^[a-zA-Z]:$/.test(parent) ? `${parent}\\` : parent;
}

export function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/")) + 1);
}

/** Whether `path` is `dir` itself or lies somewhere inside it. */
export function isWithin(dir: string, path: string): boolean {
  const d = norm(dir);
  const p = norm(path);
  return p === d || p.startsWith(d.endsWith("\\") ? d : `${d}\\`);
}

/** Where `path` is after `from` was renamed or moved to `to`; unchanged when it was not inside. */
export function remap(path: string, from: string, to: string): string {
  if (!isWithin(from, path)) return path;
  return to + path.replace(/\//g, "\\").slice(from.replace(/[\\/]+$/, "").length);
}

/** Whether something may be moved into a folder: not into itself, and not to where it already is. */
export function canMoveInto(path: string, dir: string): boolean {
  return !isWithin(path, dir) && !samePath(parentOf(path), dir);
}

export interface TreeRow {
  entry: Entry;
  depth: number;
}

/** The rows on screen: what the root holds, and under each opened folder what it holds. */
export function visibleRows(
  root: string,
  children: Record<string, Entry[] | undefined>,
  expanded: readonly string[],
): TreeRow[] {
  const open = new Set(expanded.map(norm));
  const rows: TreeRow[] = [];
  const walk = (dir: string, depth: number) => {
    for (const entry of children[dir] ?? []) {
      rows.push({ entry, depth });
      if (entry.isDir && open.has(norm(entry.path))) walk(entry.path, depth + 1);
    }
  };
  walk(root, 0);
  return rows;
}

/** Of the folders on screen, those whose listing a change to `paths` may have altered. */
export function affectedDirs(paths: readonly string[], shown: readonly string[]): string[] {
  const touched = new Set<string>();
  for (const path of paths) {
    touched.add(norm(path));
    touched.add(norm(parentOf(path)));
  }
  return shown.filter((dir) => touched.has(norm(dir)));
}

export function isMarkdown(name: string): boolean {
  return /\.(md|markdown)$/i.test(name);
}

/** "1.5 KB": a size for people. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

/**
 * The file a document's relative link or picture points at, or null when it
 * is not a file beside the document (a web address, an anchor, a drive path).
 */
export function resolveRelative(documentPath: string, href: string): string | null {
  const clean = href.split(/[?#]/)[0];
  if (clean === "" || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean) || /^[\\/]/.test(clean)) return null;
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // keep it as written
  }
  const parts = parentOf(documentPath).split(/[\\/]/);
  for (const part of decoded.split(/[\\/]/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length <= 1) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("\\");
}
