/** What the user can do to workspaces, projects and blocks, with the questions each asks first. */
import { api, type Block, type Project, type Workspace } from "../lib/api";
import { nextNeeding } from "../lib/attention";
import { focusPane } from "../lib/panes";
import { focusTerminal } from "../lib/terminals";
import { runningCount, useSessions } from "./sessions";
import { activeBlock, allBlocks, blocksOf, useStore } from "./store";

const store = () => useStore.getState();

/** A line for a confirmation that says how many programs would be ended. */
function runningDetail(blockIds: string[]): string | undefined {
  const count = runningCount(useSessions.getState().sessions, blockIds);
  return count > 0 ? `有 ${count} 個執行中的程式會被結束。` : undefined;
}

export async function createWorkspace(): Promise<void> {
  const name = await store().askName({ title: "新增 workspace", label: "名稱", okLabel: "建立" });
  if (name) await store().apply(() => api.createWorkspace(name));
}

export async function renameWorkspace(ws: Workspace): Promise<void> {
  const name = await store().askName({
    title: "重新命名 workspace",
    label: "名稱",
    initial: ws.name,
    okLabel: "重新命名",
  });
  if (name && name !== ws.name) await store().apply(() => api.renameWorkspace(ws.id, name));
}

export async function deleteWorkspace(ws: Workspace): Promise<void> {
  const blocks = blocksOf(ws);
  const ok = await store().confirm({
    title: "刪除 workspace",
    message: `要刪除「${ws.name}」嗎？裡面的 ${ws.projects.length} 個專案區塊與 ${blocks.length} 個工作區塊會一併移除。`,
    detail: runningDetail(blocks.map((b) => b.id)) ?? "你的資料夾與檔案不會被刪除。",
    okLabel: "刪除",
    danger: true,
  });
  if (ok) await store().apply(() => api.deleteWorkspace(ws.id));
}

export function switchWorkspace(id: string): Promise<boolean> {
  return store().apply(() => api.setActiveWorkspace(id));
}

export async function createProject(workspaceId: string): Promise<void> {
  const name = await store().askName({ title: "新增專案區塊", label: "名稱", okLabel: "建立" });
  if (name) await store().apply(() => api.createProject(workspaceId, name));
}

export async function renameProject(project: Project): Promise<void> {
  const name = await store().askName({
    title: "重新命名專案區塊",
    label: "名稱",
    initial: project.name,
    okLabel: "重新命名",
  });
  if (name && name !== project.name) await store().apply(() => api.renameProject(project.id, name));
}

export async function deleteProject(project: Project): Promise<void> {
  const ids = project.blocks.map((b) => b.id);
  const ok = await store().confirm({
    title: "刪除專案區塊",
    message:
      ids.length > 0
        ? `要刪除「${project.name}」嗎？裡面的 ${ids.length} 個工作區塊會一併移除。`
        : `要刪除「${project.name}」嗎？`,
    detail: runningDetail(ids) ?? (ids.length > 0 ? "你的資料夾與檔案不會被刪除。" : undefined),
    okLabel: "刪除",
    danger: true,
  });
  if (ok) await store().apply(() => api.deleteProject(project.id));
}

export function toggleProject(project: Project): Promise<boolean> {
  return store().apply(() => api.setProjectCollapsed(project.id, !project.collapsed));
}

/**
 * Bring a block before the user: in its window when the windows block on
 * screen has one for it, by itself otherwise; in another workspace if need be.
 */
export async function goToBlock(blockId: string): Promise<void> {
  const ws = store().config.workspaces.find((w) => blocksOf(w).some((b) => b.id === blockId));
  if (!ws) return;
  if (store().config.activeWorkspaceId !== ws.id) await switchWorkspace(ws.id);
  const shown = activeBlock(store().config);
  // In a cell of the split block on screen it can be worked in where it is. A
  // monitoring board is only for watching: from there the block is shown by itself.
  if (shown?.kind === "split" && (shown.cells ?? []).includes(blockId)) focusPane(blockId);
  else if (shown?.id !== blockId) await selectBlock(ws.id, blockId);
  lastGoneTo = { id: blockId, since: useSessions.getState().agents[blockId]?.since };
  useSessions.getState().attend(blockId);
  setTimeout(() => focusTerminal(blockId), 80);
}

/** The block last gone to, so that asking again moves on from it. */
let lastGoneTo: { id: string; since: number | undefined } | null = null;

/** Go to the next block that needs the user. False when none does. */
export async function goToNext(): Promise<boolean> {
  const ids = allBlocks(store().config).map((b) => b.id);
  const shown = activeBlock(store().config);
  // On a windows block the one last gone to counts as where the user is, unless it has had something new to say since.
  const agents = useSessions.getState().agents;
  const last = lastGoneTo && agents[lastGoneTo.id]?.since === lastGoneTo.since ? lastGoneTo.id : null;
  const from = shown && shown.kind !== "windows" && shown.kind !== "split" ? shown.id : last;
  const next = nextNeeding(agents, ids, from);
  if (!next) {
    const said = "沒有其他需要你的區塊。";
    store().setNotice(said);
    setTimeout(() => store().notice === said && store().setNotice(null), 2500);
    return false;
  }
  await goToBlock(next);
  return true;
}

export function selectBlock(workspaceId: string, blockId: string): Promise<boolean> {
  return store().apply(() => api.setActiveBlock(workspaceId, blockId));
}

export async function deleteBlock(block: Block): Promise<void> {
  const ok = await store().confirm({
    title: "刪除工作區塊",
    message: `要刪除「${block.name}」嗎？`,
    detail: runningDetail([block.id]) ?? "你的資料夾與檔案不會被刪除。",
    okLabel: "刪除",
    danger: true,
  });
  if (ok) await store().apply(() => api.deleteBlock(block.id));
}

/** Ending a running program is the user's call. */
async function confirmEnding(block: Block, title: string, okLabel: string): Promise<boolean> {
  if (!useSessions.getState().sessions[block.id]?.running) return true;
  return store().confirm({
    title,
    message: `「${block.name}」正在執行的程式會被結束。`,
    okLabel,
    danger: true,
  });
}

export async function restartBlock(block: Block): Promise<void> {
  if (await confirmEnding(block, "重新啟動", "結束並重新啟動")) await useSessions.getState().restart(block.id);
}

export async function stopBlock(block: Block): Promise<void> {
  if (await confirmEnding(block, "結束程式", "結束")) await useSessions.getState().stop(block.id);
}
