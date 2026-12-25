import { useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { api, type Block, type Project, type Workspace } from "../lib/api";
import { THEME_LABELS, useTheme, type ThemeChoice } from "../lib/theme";
import { dropOnWindows } from "../lib/panes";
import { inbox, isWaiting, needsMe } from "../lib/attention";
import { blockDrop, projectDrop, staysInPlace, type Row } from "../lib/reorder";
import {
  createProject,
  createWorkspace,
  deleteBlock,
  deleteProject,
  deleteWorkspace,
  renameProject,
  renameWorkspace,
  goToNext,
  restartBlock,
  selectBlock,
  stopBlock,
  switchWorkspace,
  toggleProject,
} from "../state/actions";
import { activityOf, runningCount, useSessions } from "../state/sessions";
import { useChanges } from "../state/changes";
import { activeWorkspace, blocksOf, useStore } from "../state/store";
import { IconChevron, IconKeyboard, IconMore, IconPlus, IconPrompt, IconSwitch, KindIcon } from "./icons";
import { useAnnotate } from "../lib/annotate";
import { UsageBox } from "./UsageBox";
import { useFocus } from "../lib/focus";
import { ContextMenu, menuAt, type MenuEntry, type MenuItem, type MenuState } from "./Menu";

declare const __APP_VERSION__: string;

/** Each version is named after a kind of snow, in turn: Powder, Rime, Sleet, Graupel, Firn. */
const CODENAME = "Rime";

/** "none": a block without a program, which has no state to show. */
type BlockState = "permission" | "question" | "error" | "done" | "unread" | "working" | "running" | "ended" | "idle" | "none";

const STATE_LABEL: Record<BlockState, string> = {
  permission: "等你回答",
  question: "等你回答",
  error: "出錯",
  done: "完成",
  unread: "有新動靜",
  working: "工作中",
  running: "執行中",
  ended: "已結束",
  idle: "尚未啟動",
  none: "",
};

function useBlockState(blockId: string, kind: string): BlockState {
  const session = useSessions((s) => s.sessions[blockId]);
  const activity = useSessions((s) => activityOf(s.activity, blockId));
  const agent = useSessions((s) => s.agents[blockId]);
  if (kind !== "cli") return "none";
  // An agent that says how it is doing is believed over what its output looks like.
  if (agent) {
    if (agent.state === "working" || needsMe(agent)) return agent.state;
    return session?.running ? "running" : "ended";
  }
  if (activity.unread) return "unread";
  if (activity.working) return "working";
  if (session?.running) return "running";
  return session ? "ended" : "idle";
}

function BlockRow({
  block,
  projectId,
  active,
  dragged,
  onSelect,
  onMenu,
  onDragStart,
}: {
  block: Block;
  projectId: string;
  active: boolean;
  dragged: boolean;
  onSelect: () => void;
  onMenu: (e: MouseEvent) => void;
  onDragStart: (e: ReactPointerEvent) => void;
}) {
  const state = useBlockState(block.id, block.kind);
  /** A changes block says how many files have changed, without being opened. */
  const changed = useChanges((s) => {
    const l = s.lists[block.id];
    return block.kind === "changes" && l?.state === "ok" && l.folder === block.cwd ? l.total : 0;
  });
  return (
    <div
      className={`block-row state-${state}${active ? " is-active" : ""}${dragged ? " is-dragged" : ""}`}
      data-row="block"
      data-id={block.id}
      data-project={projectId}
      onPointerDown={onDragStart}
      onContextMenu={onMenu}
    >
      <button className="block-main" onClick={onSelect} title={block.cwd} aria-current={active ? "true" : undefined}>
        <span className="block-icon">
          <KindIcon kind={block.kind} />
        </span>
        <span className="block-name">{block.name}</span>
        {state !== "none" && <span className="block-state" title={STATE_LABEL[state]} aria-label={STATE_LABEL[state]} />}
        {changed > 0 && (
          <span className="block-count" title={`${changed} 個檔案還沒提交`} aria-label={`${changed} 個檔案還沒提交`}>
            {changed}
          </span>
        )}
      </button>
      <button className="row-action" aria-label={`「${block.name}」的選單`} title="更多" onClick={onMenu}>
        <IconMore />
      </button>
    </div>
  );
}

function WorkspaceSwitcher({ workspace, onMenu }: { workspace: Workspace | null; onMenu: (e: MouseEvent) => void }) {
  const config = useStore((s) => s.config);
  /** Another workspace has a block with news. */
  const elsewhere = useSessions((s) =>
    config.workspaces.some(
      (w) => w.id !== workspace?.id && blocksOf(w).some((b) => activityOf(s.activity, b.id).unread),
    ),
  );
  return (
    <button className="workspace-switcher" onClick={onMenu} aria-haspopup="menu" title="切換或管理 workspace">
      <span className="workspace-name">{workspace?.name ?? "尚未建立 workspace"}</span>
      {elsewhere && <span className="dot-unread" title="其他 workspace 有新動靜" aria-label="其他 workspace 有新動靜" />}
      <IconSwitch />
    </button>
  );
}

interface DragState {
  kind: "block" | "project";
  id: string;
  label: string;
  x: number;
  y: number;
  /** Where the landing line is, from the top of the list; null for no move. */
  lineY: number | null;
}

export function Sidebar() {
  const config = useStore((s) => s.config);
  const openBlockDialog = useStore((s) => s.openBlockDialog);
  const sessions = useSessions((s) => s.sessions);
  const activity = useSessions((s) => s.activity);
  const ws = activeWorkspace(config);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  /** A drag just ended: the click that follows it is not a selection. */
  const justDragged = useRef(false);

  const choice = useTheme((s) => s.choice);
  const agents = useSessions((s) => s.agents);
  /** Every block, in any workspace, that needs the user. */
  const waiting = inbox(agents, config.workspaces.flatMap((w) => blocksOf(w)).map((b) => b.id));

  const showMenu = (e: MouseEvent, items: MenuEntry[]) => setMenu(menuAt(e, items));

  const themeMenu = (e: MouseEvent) =>
    showMenu(
      e,
      (["dark", "light", "system"] as ThemeChoice[]).map((c) => ({
        label: THEME_LABELS[c],
        checked: c === choice,
        onSelect: () => useTheme.getState().choose(c),
      })),
    );

  const workspaceMenu = (e: MouseEvent) => {
    // Choosing one, and changing the one chosen, are kept apart.
    const items: MenuEntry[] = config.workspaces.map((w) => {
      const ids = blocksOf(w).map((b) => b.id);
      const running = runningCount(sessions, ids);
      const news = ids.some((id) => activityOf(activity, id).unread);
      return {
        label: w.name,
        checked: w.id === ws?.id,
        note: news ? "● 有新動靜" : running > 0 ? `${running} 個執行中` : undefined,
        noteNew: news,
        onSelect: () => void switchWorkspace(w.id),
      };
    });
    if (items.length > 0) items.unshift({ heading: "切換 workspace" });
    if (items.length > 0) items.push({ separator: true });
    items.push({ label: "新增 workspace…", onSelect: () => void createWorkspace() });
    if (ws) {
      items.push({ separator: true }, { heading: `目前：${ws.name}` });
      items.push({ label: "重新命名…", onSelect: () => void renameWorkspace(ws) });
      items.push({ label: "刪除…", danger: true, onSelect: () => void deleteWorkspace(ws) });
    }
    showMenu(e, items);
  };

  const projectMenu = (e: MouseEvent, project: Project) =>
    showMenu(e, [
      { label: "新增工作區塊…", onSelect: () => openBlockDialog({ projectId: project.id }) },
      { label: "重新命名…", onSelect: () => void renameProject(project) },
      { label: "刪除…", danger: true, onSelect: () => void deleteProject(project) },
      { label: "新增專案區塊…", onSelect: () => ws && void createProject(ws.id) },
    ]);

  /** Right-clicking the empty part of the list: the workspace's own menu. */
  const treeMenu = (e: MouseEvent) => {
    if (!ws) return;
    showMenu(e, [{ label: "新增專案區塊…", onSelect: () => void createProject(ws.id) }]);
  };

  const blockMenu = (e: MouseEvent, block: Block) => {
    const running = Boolean(sessions[block.id]?.running);
    const program: MenuItem[] =
      block.kind === "cli"
        ? [
            { label: running ? "重新啟動" : "啟動", onSelect: () => void restartBlock(block) },
            { label: "結束程式", disabled: !running, onSelect: () => void stopBlock(block) },
          ]
        : [];
    showMenu(e, [
      { label: "設定…", onSelect: () => openBlockDialog({ block }) },
      ...program,
      { label: "刪除…", danger: true, onSelect: () => void deleteBlock(block) },
    ]);
  };

  /** Where the rows are right now, for working out a landing place. */
  const measure = () => {
    const root = tree.current;
    const rows: Row[] = [];
    const sections: Array<{ id: string; top: number; bottom: number }> = [];
    if (!root) return { rows, sections };
    for (const el of root.querySelectorAll<HTMLElement>("[data-row]")) {
      const { top, bottom } = el.getBoundingClientRect();
      const id = el.dataset.id as string;
      if (el.dataset.row === "project") rows.push({ type: "project", id, top, bottom });
      else rows.push({ type: "block", id, projectId: el.dataset.project as string, top, bottom });
    }
    for (const el of root.querySelectorAll<HTMLElement>("[data-section]")) {
      const { top, bottom } = el.getBoundingClientRect();
      sections.push({ id: el.dataset.section as string, top, bottom });
    }
    return { rows, sections };
  };

  const startDrag = (e: ReactPointerEvent, kind: "block" | "project", id: string, label: string) => {
    if (e.button !== 0 || !ws) return;
    // The buttons at the end of a row are not handles.
    if ((e.target as HTMLElement).closest(".row-action")) return;
    const start = { x: e.clientX, y: e.clientY };
    let moving = false;
    let landing: { projectId?: string; before: string | null } | null = null;
    let onWindows: { x: number; y: number } | null = null;

    const move = (ev: PointerEvent) => {
      if (!moving && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 6) return;
      moving = true;
      const root = tree.current;
      if (!root) return;
      // Over a block that shows other blocks: letting go there gives the block a window or a cell.
      const over = kind === "block" ? document.elementFromPoint(ev.clientX, ev.clientY) : null;
      onWindows = over?.closest(".windows-canvas, .split-area") ? { x: ev.clientX, y: ev.clientY } : null;
      if (onWindows) {
        landing = null;
        setDrag({ kind, id, label, x: ev.clientX, y: ev.clientY, lineY: null });
        return;
      }
      const { rows, sections } = measure();
      let lineY: number | null = null;
      landing = null;
      if (kind === "block") {
        const drop = blockDrop(rows, ev.clientY, id);
        const current = ws.projects.find((p) => p.blocks.some((b) => b.id === id));
        if (drop) {
          const ids = ws.projects.find((p) => p.id === drop.projectId)?.blocks.map((b) => b.id) ?? [];
          const same = current?.id === drop.projectId && staysInPlace(ids, id, drop.before);
          if (!same) {
            landing = { projectId: drop.projectId, before: drop.before };
            lineY = drop.lineY;
          }
        }
      } else {
        const drop = projectDrop(sections, ev.clientY, id);
        if (drop && !staysInPlace(ws.projects.map((p) => p.id), id, drop.before)) {
          landing = { before: drop.before };
          lineY = drop.lineY;
        }
      }
      const box = root.getBoundingClientRect();
      setDrag({
        kind,
        id,
        label,
        x: ev.clientX,
        y: ev.clientY,
        lineY: lineY === null ? null : lineY - box.top + root.scrollTop,
      });
    };

    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      setDrag(null);
      if (!moving) return;
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
      if (onWindows) return dropOnWindows(id, onWindows.x, onWindows.y);
      const to = landing;
      if (!to) return;
      void useStore
        .getState()
        .apply(() =>
          kind === "block" ? api.moveBlock(id, to.projectId as string, to.before) : api.moveProject(id, to.before),
        );
    };
    const cancel = () => {
      landing = null;
      onWindows = null;
      end();
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
  };

  /** Run `action` unless this click is the tail end of a drag. */
  const unlessDragged = (action: () => void) => () => {
    if (!justDragged.current) action();
  };

  return (
    <aside className="sidebar">
      <WorkspaceSwitcher workspace={ws} onMenu={workspaceMenu} />
      <div className={`tree${drag ? " is-dragging" : ""}`} ref={tree} onContextMenu={treeMenu}>
        {ws?.projects.map((project) => {
          const news = project.collapsed && project.blocks.some((b) => activityOf(activity, b.id).unread);
          return (
            <section
              key={project.id}
              className={`project${drag?.kind === "project" && drag.id === project.id ? " is-dragged" : ""}`}
              data-section={project.id}
            >
              <div
                className="project-head"
                data-row="project"
                data-id={project.id}
                onPointerDown={(e) => startDrag(e, "project", project.id, project.name)}
                onContextMenu={(e) => projectMenu(e, project)}
              >
                <button
                  className="project-toggle"
                  aria-expanded={!project.collapsed}
                  onClick={unlessDragged(() => void toggleProject(project))}
                >
                  <IconChevron open={!project.collapsed} />
                  <span className="project-name">{project.name}</span>
                  {news && <span className="dot-unread" title="有新動靜" aria-label="有新動靜" />}
                </button>
                <button
                  className="row-action is-always"
                  aria-label={`在「${project.name}」新增工作區塊`}
                  title="新增工作區塊"
                  onClick={() => openBlockDialog({ projectId: project.id })}
                >
                  <IconPlus />
                </button>
                <button
                  className="row-action"
                  aria-label={`「${project.name}」的選單`}
                  title="更多"
                  onClick={(e) => projectMenu(e, project)}
                >
                  <IconMore />
                </button>
              </div>
              {!project.collapsed &&
                project.blocks.map((block) => (
                  <BlockRow
                    key={block.id}
                    block={block}
                    projectId={project.id}
                    active={ws.activeBlockId === block.id}
                    dragged={drag?.kind === "block" && drag.id === block.id}
                    onSelect={unlessDragged(() => void selectBlock(ws.id, block.id))}
                    onMenu={(e) => blockMenu(e, block)}
                    onDragStart={(e) => startDrag(e, "block", block.id, block.name)}
                  />
                ))}
            </section>
          );
        })}
        {drag && drag.lineY !== null && <div className="drop-line" style={{ top: drag.lineY }} />}
      </div>
      {/* Kept free for voice and other tools to come. */}
      {waiting.length > 0 && (
        <button
          type="button"
          className={`inbox-button${waiting.some((id) => isWaiting(agents[id])) ? " is-waiting" : ""}`}
          title="到下一個需要你的區塊（Ctrl+Shift+A）"
          onClick={() => void goToNext()}
        >
          <span className="inbox-count">{waiting.length}</span>
          <span>個區塊需要你</span>
          <kbd>Ctrl+Shift+A</kbd>
        </button>
      )}
      <UsageBox />
      <footer className="sidebar-footer">
        <span aria-hidden="true" title={`FlurryDeck ${__APP_VERSION__}「${CODENAME}」`}>
          {__APP_VERSION__}
        </span>
        <button type="button" className="annotate-button" title="標註剪貼簿裡的截圖，送給 agent（Ctrl+Shift+S）" onClick={() => useAnnotate.getState().show()}>
          截圖
        </button>
        <button type="button" className="focus-button" title="只留工作區塊：全螢幕，並收起這份清單（F11）" onClick={() => void useFocus.getState().set(true)}>
          專心
        </button>
        <button
          type="button"
          className="prompts-button"
          aria-label="系統提示詞"
          title="系統提示詞：啟動 Claude Code 時帶著的話"
          onClick={() => useStore.getState().showPrompts()}
        >
          <IconPrompt />
        </button>
        <button
          type="button"
          className="shortcuts-button"
          aria-label="快捷鍵"
          title="快捷鍵一覽"
          onClick={() => useStore.getState().showShortcuts()}
        >
          <IconKeyboard />
        </button>
        <button type="button" className="theme-button" onClick={themeMenu}>
          外觀：{THEME_LABELS[choice]}
        </button>
      </footer>
      {drag && (
        <div className="drag-ghost" style={{ left: drag.x + 12, top: drag.y + 8 }}>
          {drag.label}
        </div>
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </aside>
  );
}
