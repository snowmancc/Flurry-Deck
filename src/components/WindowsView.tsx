import { useEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { api, type Block, type Pane } from "../lib/api";
import {
  addPane,
  candidates,
  clampZoom,
  livePanes,
  movePane,
  panTo,
  raise,
  removePane,
  resizePane,
  setDropTarget,
  setPaneFocuser,
  CARD_ZOOM,
  zoomAt,
  zoomStep,
  ZOOM_MAX,
  ZOOM_MIN,
  type Layout,
} from "../lib/panes";
import { AGENT_LABEL, needsMe, oneLine } from "../lib/attention";
import { Watching } from "../lib/watching";
import { selectBlock } from "../state/actions";
import { activityOf, useSessions } from "../state/sessions";
import { activeWorkspace, blocksOf, useStore } from "../state/store";
import { BlockView } from "./BlockView";
import { IconClose, IconExpand, KindIcon } from "./icons";
import { ContextMenu, menuAt, type MenuItem, type MenuState } from "./Menu";

/**
 * A terminal too small to read, as its state and the last thing its agent
 * said, in letters that stay readable however small the surface is shown.
 */
function StatusCard({ block, scale }: { block: Block; scale: number }) {
  const session = useSessions((s) => s.sessions[block.id]);
  const agent = useSessions((s) => s.agents[block.id]);
  const activity = useSessions((s) => activityOf(s.activity, block.id));
  const state = agent ? agent.state : !session ? "idle" : !session.running ? "ended" : activity.working ? "working" : "running";
  const label = agent
    ? AGENT_LABEL[agent.state]
    : { idle: "尚未啟動", ended: "已結束", working: "工作中", running: "執行中" }[state as "idle" | "ended" | "working" | "running"];
  return (
    <div
      className={`status-card card-${state}${agent && needsMe(agent) ? " needs-me" : ""}`}
      style={{ fontSize: `${Math.round(13 / scale)}px` }}
    >
      <span className="card-name">{block.name}</span>
      <span className="card-state">{label}</span>
      {agent?.message && <span className="card-message">{oneLine(agent.message, 200)}</span>}
    </div>
  );
}

const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

/**
 * The monitoring board: a surface without edges on which other blocks of the
 * workspace are shown as windows that can be moved and sized, to be watched.
 * Nothing is worked in here: a terminal takes no keys, a drawing is a picture,
 * files are not changed. The windows are views of those blocks: closing one
 * takes nothing away from its block, and each leads to its block's own view.
 */
export function WindowsView({ block }: { block: Block }) {
  const config = useStore((s) => s.config);
  const openBlockDialog = useStore((s) => s.openBlockDialog);
  const blocks = blocksOf(activeWorkspace(config));
  /** The layout while it is being dragged about, before it is saved. */
  const [draft, setDraft] = useState<Layout | null>(null);
  const [moving, setMoving] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const canvas = useRef<HTMLDivElement>(null);

  const saved: Layout = {
    panes: livePanes(block.panes, blocks),
    panX: block.panX,
    panY: block.panY,
    zoom: block.zoom ? clampZoom(block.zoom) : 100,
  };
  const layout = draft ?? saved;
  const current = useRef(layout);
  current.current = layout;

  /** Saves asked for so far, and whether something is being dragged: the draft is let go only when all is settled. */
  const saves = useRef(0);
  const dragging = useRef(false);
  const wheel = useRef<number | null>(null);

  const save = async (next: Layout) => {
    const mine = ++saves.current;
    current.current = next;
    setDraft(next);
    await useStore.getState().apply(() => api.setPanes(block.id, next.panes, next.panX, next.panY, next.zoom));
    if (mine !== saves.current || dragging.current) return;
    setDraft(null);
    // The whiteboards work out where the pointer is from where they last were.
    window.dispatchEvent(new Event("resize"));
  };

  /** Follow the pointer until it is let go, then keep what came of it. */
  const gesture = (e: ReactPointerEvent, change: (start: Layout, dx: number, dy: number) => Layout) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const start = current.current;
    const from = { x: e.clientX, y: e.clientY };
    let last = start;
    dragging.current = true;
    const move = (ev: PointerEvent) => {
      last = change(start, ev.clientX - from.x, ev.clientY - from.y);
      current.current = last;
      setMoving(true);
      setDraft(last);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      dragging.current = false;
      setMoving(false);
      // Saved even when nothing moved: an earlier save may have been waiting for the drag to end.
      void save(last);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const changePane = (start: Layout, blockId: string, change: (pane: Pane) => Pane): Layout => ({
    ...start,
    panes: start.panes.map((p) => (p.blockId === blockId ? change(p) : p)),
  });

  const bringForward = (blockId: string) => {
    const next = raise(current.current.panes, blockId);
    if (next !== current.current.panes) void save({ ...current.current, panes: next });
  };

  const add = (blockId: string, at?: { x: number; y: number }) =>
    void save({ ...current.current, panes: addPane(current.current, blockId, at) });

  /** A place on screen, as a place on the surface. */
  const onSurface = (clientX: number, clientY: number) => {
    const box = canvas.current?.getBoundingClientRect();
    const scale = current.current.zoom / 100;
    return {
      x: (clientX - (box?.left ?? 0) - current.current.panX) / scale,
      y: (clientY - (box?.top ?? 0) - current.current.panY) / scale,
    };
  };

  // A block dragged from the list and let go here gets a window there.
  useEffect(() => {
    setDropTarget((blockId, x, y) => {
      const dropped = useStore
        .getState()
        .config.workspaces.flatMap((w) => blocksOf(w))
        .find((b) => b.id === blockId);
      if (!dropped || dropped.kind === "windows" || dropped.kind === "split") return;
      add(blockId, onSurface(x, y));
    });
    return () => setDropTarget(null);
  }, [block.id]);

  // Asked from elsewhere (the next block that needs the user): its window comes in front and into view.
  useEffect(() => {
    setPaneFocuser((blockId) => {
      const pane = current.current.panes.find((p) => p.blockId === blockId);
      if (!pane) return;
      void save({ ...current.current, panes: raise(current.current.panes, blockId), ...panTo(pane, current.current.zoom) });
    });
    return () => setPaneFocuser(null);
  }, [block.id]);

  const addMenu = (e: MouseEvent, at?: { x: number; y: number }) => {
    const free = candidates(layout.panes, blocks);
    const items: MenuItem[] =
      free.length > 0
        ? free.map((b) => ({ label: `加入「${b.name}」`, onSelect: () => add(b.id, at) }))
        : [{ label: blocks.length > 1 ? "每個工作區塊都已經有視窗了" : "這個 workspace 還沒有其他工作區塊", disabled: true, onSelect: () => {} }];
    setMenu(menuAt(e, items));
  };

  const findMenu = (e: MouseEvent) =>
    setMenu(
      menuAt(
        e,
        layout.panes.map((p) => ({
          label: blocks.find((b) => b.id === p.blockId)?.name ?? "",
          onSelect: () => void save({ ...current.current, panes: raise(current.current.panes, p.blockId), ...panTo(p, current.current.zoom) }),
        })),
      ),
    );

  /** Show the surface at another size; the middle of the view stays put unless a point is given. */
  const zoomTo = (zoom: number, at?: { x: number; y: number }) => {
    const box = canvas.current?.getBoundingClientRect();
    const cx = at ? at.x - (box?.left ?? 0) : (box?.width ?? 0) / 2;
    const cy = at ? at.y - (box?.top ?? 0) : (box?.height ?? 0) / 2;
    const next = zoomAt(current.current, zoom, cx, cy);
    if (next.zoom === current.current.zoom) return;
    current.current = next;
    setDraft(next);
    if (wheel.current !== null) clearTimeout(wheel.current);
    wheel.current = window.setTimeout(() => void save(current.current), 300);
  };

  // The wheel, heard directly: with Ctrl it sizes the surface, and the page itself must not be sized.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement;
      const ground = target === el || target.classList.contains("windows-surface");
      if (e.ctrlKey) {
        // Inside a window the wheel belongs to what is shown there (a drawing has its own size).
        if (!ground && !target.closest(".pane-title")) return;
        e.preventDefault();
        zoomTo(current.current.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), { x: e.clientX, y: e.clientY });
        return;
      }
      if (!ground) return;
      const now = current.current;
      const next = { ...now, panX: Math.round(now.panX - e.deltaX), panY: Math.round(now.panY - e.deltaY) };
      current.current = next;
      setDraft(next);
      // Written once the wheel has come to rest, not at every notch.
      if (wheel.current !== null) clearTimeout(wheel.current);
      wheel.current = window.setTimeout(() => void save(current.current), 300);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [block.id]);

  const scale = layout.zoom / 100;

  const isGround = (target: EventTarget) =>
    target === canvas.current || (target as HTMLElement).classList.contains("windows-surface");

  return (
    <section className="block-view">
      <header className="block-header">
        <span className="block-icon">
          <KindIcon kind={block.kind} />
        </span>
        <h1>{block.name}</h1>
        <span className="block-meta">
          <span className="meta-cwd">{layout.panes.length > 0 ? `${layout.panes.length} 個視窗` : ""}</span>
        </span>
        <span className="zoom-control">
          <button className="ghost" aria-label="縮小" title="縮小（Ctrl + 滾輪）" disabled={layout.zoom <= ZOOM_MIN} onClick={() => zoomTo(zoomStep(layout.zoom, -1))}>
            −
          </button>
          <button className="ghost zoom-value" title="回到 100%" onClick={() => zoomTo(100)}>
            {layout.zoom}%
          </button>
          <button className="ghost" aria-label="放大" title="放大（Ctrl + 滾輪）" disabled={layout.zoom >= ZOOM_MAX} onClick={() => zoomTo(zoomStep(layout.zoom, 1))}>
            +
          </button>
        </span>
        <button className="ghost" onClick={(e) => addMenu(e)}>
          加入區塊
        </button>
        <button className="ghost" disabled={layout.panes.length === 0} title="移到某個視窗所在的位置" onClick={findMenu}>
          找視窗
        </button>
        <button className="ghost" onClick={() => openBlockDialog({ block })}>
          設定
        </button>
      </header>
      <div
        ref={canvas}
        className={`windows-canvas${moving ? " is-moving" : ""}${scale !== 1 ? " is-zoomed" : ""}`}
        style={{ backgroundPosition: `${layout.panX}px ${layout.panY}px`, backgroundSize: `${24 * scale}px ${24 * scale}px` }}
        onPointerDown={(e) => {
          if (isGround(e.target)) gesture(e, (s, dx, dy) => ({ ...s, panX: Math.round(s.panX + dx), panY: Math.round(s.panY + dy) }));
        }}
        onScroll={(e) => {
          // Giving the keyboard to something out of view scrolls it into view; the ground moves only by its own means.
          e.currentTarget.scrollTop = 0;
          e.currentTarget.scrollLeft = 0;
        }}
        onContextMenu={(e) => {
          if (isGround(e.target)) addMenu(e, onSurface(e.clientX, e.clientY));
        }}
      >
        <div className="windows-surface" style={{ left: layout.panX, top: layout.panY, transform: `scale(${scale})` }}>
          {/* Kept in one order whatever is in front: moving a view about in the page would upset it. */}
          {[...layout.panes]
            .sort((a, b) => a.blockId.localeCompare(b.blockId))
            .map((pane) => {
              const shown = blocks.find((b) => b.id === pane.blockId) as Block;
              const depth = layout.panes.indexOf(pane);
              return (
                <div
                  key={pane.blockId}
                  className={`pane${depth === layout.panes.length - 1 ? " is-front" : ""}`}
                  data-block={pane.blockId}
                  data-kind={shown.kind}
                  style={{ left: pane.x, top: pane.y, width: pane.w, height: pane.h, zIndex: depth + 1 }}
                  onPointerDownCapture={() => {
                    bringForward(pane.blockId);
                    useSessions.getState().attend(pane.blockId);
                  }}
                >
                  <div
                    className="pane-title"
                    onPointerDown={(e) => {
                      if ((e.target as HTMLElement).closest("button")) return;
                      gesture(e, (s, dx, dy) => changePane(s, pane.blockId, (p) => movePane(p, (dx * 100) / s.zoom, (dy * 100) / s.zoom)));
                    }}
                  >
                    <span className="block-icon">
                      <KindIcon kind={shown.kind} />
                    </span>
                    <span className="pane-name">{shown.name}</span>
                    <button
                      className="ghost pane-close pane-alone"
                      aria-label={`單獨顯示「${shown.name}」`}
                      title="到這個工作區塊自己的畫面去操作"
                      onClick={() => {
                        const ws = activeWorkspace(useStore.getState().config);
                        if (ws) void selectBlock(ws.id, pane.blockId);
                      }}
                    >
                      <IconExpand />
                    </button>
                    <button
                      className="ghost pane-close"
                      aria-label={`關閉「${shown.name}」的視窗`}
                      title="關閉視窗（工作區塊還在，程式也繼續執行）"
                      onClick={() => void save({ ...current.current, panes: removePane(current.current.panes, pane.blockId) })}
                    >
                      <IconClose />
                    </button>
                  </div>
                  <div className="pane-body">
                    {shown.kind === "cli" && layout.zoom <= CARD_ZOOM ? (
                      <StatusCard block={shown} scale={scale} />
                    ) : (
                      <Watching.Provider value={true}>
                        <BlockView block={shown} />
                      </Watching.Provider>
                    )}
                  </div>
                  {EDGES.map((edges) => (
                    <div
                      key={edges}
                      className={`pane-edge edge-${edges}`}
                      onPointerDown={(e) =>
                        gesture(e, (s, dx, dy) =>
                          changePane(s, pane.blockId, (p) => resizePane(p, edges, (dx * 100) / s.zoom, (dy * 100) / s.zoom)),
                        )
                      }
                    />
                  ))}
                </div>
              );
            })}
        </div>
        {layout.panes.length === 0 && (
          <div className="placeholder windows-empty">
            <h2>還沒有視窗</h2>
            <p>把左側的工作區塊拖進來，或在這裡按右鍵加入。視窗可以拖曳、調整大小，空白處可以拖曳移動整個版面。</p>
            <p className="muted">監控板只用來看：要打字、畫圖或管理檔案，按視窗右上角的箭頭到那個工作區塊去。</p>
          </div>
        )}
      </div>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </section>
  );
}
