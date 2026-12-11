/** What the user can do to the files of a directory block, with the questions each asks first. */
import { open } from "@tauri-apps/plugin-dialog";
import { api, errorMessage, type Entry } from "../lib/api";
import { canMoveInto, parentOf, samePath } from "../lib/filetree";
import { useDirs } from "./dirs";
import { useStore } from "./store";

const store = () => useStore.getState();
const dirs = () => useDirs.getState();

/** Run a change; what goes wrong is shown, not thrown. */
async function attempt<T>(change: () => Promise<T>): Promise<T | null> {
  try {
    const value = await change();
    store().setError(null);
    return value;
  } catch (e) {
    store().setError(errorMessage(e));
    return null;
  }
}

/** Choose the entry at `path` once its folder's listing shows it. */
function selectPath(blockId: string, path: string): void {
  const lists = Object.values(dirs().dirs[blockId]?.children ?? {});
  const entry = lists.flat().find((e) => samePath(e.path, path));
  if (entry) dirs().select(blockId, entry);
}

async function create(blockId: string, dir: string, folder: boolean): Promise<void> {
  const name = await store().askName({
    title: folder ? "新增資料夾" : "新增檔案",
    label: `名稱（建立在 ${dir}）`,
    okLabel: "建立",
    maxLength: 255,
  });
  if (!name) return;
  const made = await attempt(() => (folder ? api.folderCreate(blockId, dir, name) : api.fileCreate(blockId, dir, name)));
  if (made === null) return;
  await dirs().reveal(blockId, dir);
  await dirs().refresh(blockId);
  selectPath(blockId, made);
}

export const newFile = (blockId: string, dir: string) => create(blockId, dir, false);
export const newFolder = (blockId: string, dir: string) => create(blockId, dir, true);

export async function renameEntry(blockId: string, entry: Entry): Promise<void> {
  const dot = entry.name.lastIndexOf(".");
  const name = await store().askName({
    title: entry.isDir ? "重新命名資料夾" : "重新命名檔案",
    label: "名稱",
    initial: entry.name,
    okLabel: "重新命名",
    maxLength: 255,
    selectTo: !entry.isDir && dot > 0 ? dot : undefined,
  });
  if (!name || name === entry.name) return;
  const to = await attempt(() => api.entryRename(blockId, entry.path, name));
  if (to === null) return;
  await dirs().relocated(blockId, entry.path, to);
  selectPath(blockId, to);
}

export async function deleteEntry(blockId: string, entry: Entry): Promise<void> {
  const ok = await store().confirm({
    title: entry.isDir ? "刪除資料夾" : "刪除檔案",
    message: entry.isDir
      ? `要把資料夾「${entry.name}」和裡面的所有東西移到資源回收筒嗎？`
      : `要把「${entry.name}」移到資源回收筒嗎？`,
    detail: "之後可以從資源回收筒還原。",
    okLabel: "移到資源回收筒",
    danger: true,
  });
  if (!ok) return;
  if ((await attempt(() => api.entryDelete(blockId, entry.path))) === null) return;
  await dirs().removed(blockId, entry.path);
}

/** Move the entry into `dir`, a folder of the same block. */
export async function moveEntry(blockId: string, entry: Entry, dir: string): Promise<void> {
  if (!canMoveInto(entry.path, dir)) return;
  const to = await attempt(() => api.entryMove(blockId, entry.path, dir));
  if (to === null) return;
  await dirs().reveal(blockId, dir);
  await dirs().relocated(blockId, entry.path, to);
  selectPath(blockId, to);
}

/** Ask which folder to move the entry into. */
export async function moveEntryElsewhere(blockId: string, entry: Entry, root: string): Promise<void> {
  const picked = await attempt(() =>
    open({ directory: true, multiple: false, title: `把「${entry.name}」搬移到…`, defaultPath: parentOf(entry.path) || root }),
  );
  const dir = Array.isArray(picked) ? picked[0] : picked;
  if (dir) await moveEntry(blockId, entry, dir);
}

export function openEntry(blockId: string, path: string): Promise<void | null> {
  return attempt(() => api.entryOpen(blockId, path));
}

export function revealEntry(blockId: string, path: string): Promise<void | null> {
  return attempt(() => api.entryReveal(blockId, path));
}

export function copyPath(path: string): Promise<void | null> {
  return attempt(() => navigator.clipboard.writeText(path));
}

/** Follow a link in a document: to the web, or to `target`, a file of the same block. */
export async function followLink(blockId: string, href: string, target: string | null): Promise<void> {
  if (/^(https?:|mailto:)/i.test(href)) {
    await attempt(() => api.linkOpen(href));
    return;
  }
  if (!target) return;
  await dirs().reveal(blockId, parentOf(target));
  selectPath(blockId, target);
}
