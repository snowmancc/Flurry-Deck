import { useEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { api, type Block } from "../lib/api";
import { setDropTarget, setPaneFocuser } from "../lib/panes";
import { cellRects, cleanLines, dragLines, LAYOUTS, layoutOf, liveCells, moveLine, placeBlock, refitCells, splitCandidates, type Line } from "../lib/split";
import { focusTerminal } from "../lib/terminals";
import { selectBlock } from "../state/actions";
import { useSessions } from "../state/sessions";
import { activeWorkspace, blocksOf, useStore } from "../state/store";
import { BlockView } from "./BlockView";
import { IconClose, IconExpand, KindIcon } from "./icons";
import { ContextMenu, menuAt, type MenuItem, type MenuState } from "./Menu";

interface Split {
  layout: string;
  cells: string[];
  lines: number[];
}

const percent = (thousandths: number) => `${thousandths / 10}%`;

/** A small picture of a layout, to choose it by. */
function LayoutPicture({ id }: { id: string }) {
  return (
    <span className="layout-picture" aria-hidden="true">
      {cellRects(id, layoutOf(id).lines).map((r, i) => (
        <span key={i} style={{ left: percent(r.x), top: percent(r.y), width: percent(r.w), height: percent(r.h) }} />
      ))}
    </span>
  );
}

/**
 * The main area divided into cells that always fill it, each showing another
 * block of the workspace exactly as it is by itself: the same program, the
 * same file, worked in the same way. Taking a block out of its cell takes
 * nothing away from the block.
 */
export function SplitView({ block }: { block: Block }) {
  const config = useStore((s) => s.config);
  const openBlockDialog = useStore((s) => s.openBlockDialog);
  const blocks = blocksOf(activeWorkspace(config));
  /** The division while a line is dragged, before it is saved. */
  const [draft, setDraft] = useState<Split | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  /** The cell the keyboard was last given to. */
  const [front, setFront] = useState<number | null>(null);
  /** A cell being carried to another, and the one it is over. */
  const [carried, setCarried] = useState<{ from: number; over: number | null } | null>(null);
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLDivElement>(null);

  const layout = layoutOf(block.layout).id;
  const saved: Split = { layout, cells: liveCells(layout, block.cells ?? [], blocks), lines: cleanLines(layout, block.ratios ?? []) };
  const split = draft ?? saved;
  const current = useRef(split);
  current.current = split;
  const saves = useRef(0);

  const save = async (next: Split) => {
    const mine = ++saves.current;
    current.current = next;
    setDraft(next);
    await useStore.getState().apply(() => api.setSplit(block.id, next.layout, next.cells, next.lines));
    if (mine !== saves.current) return;
    setDraft(null);
    // What is shown works out where the pointer is from where it last was.
    window.dispatchEvent(new Event("resize"));
  };

  const put = (index: number, blockId: string) => {
    void save({ ...current.current, cells: placeBlock(current.current.cells, index, blockId) });
    setFront(index);
  };

  /** The cell at a point of the screen. */
  const cellAt = (x: number, y: number): number | null => {
    const cell = document.elementFromPoint(x, y)?.closest<HTMLElement>(".split-cell");
    return cell && area.current?.contains(cell) ? Number(cell.dataset.index) : null;
  };

  // A block dragged from the list and let go over a cell is shown there.
  useEffect(() => {
    setDropTarget((blockId, x, y) => {
      const dropped = blocksOf(activeWorkspace(useStore.getState().config)).find((b) => b.id === blockId);
      const index = cellAt(x, y);
      if (!dropped || dropped.kind === "windows" || dropped.kind === "split" || index === null) return;
      put(index, blockId);
    });
    return () => setDropTarget(null);
  }, [block.id]);

  // Asked from elsewhere (the next block that needs the user): its cell gets the keyboard.
  useEffect(() => {
    setPaneFocuser((blockId) => {
      const index = current.current.cells.indexOf(blockId);
      if (index < 0) return;
      setFront(index);
      focusTerminal(blockId);
    });
    return () => setPaneFocuser(null);
  }, [block.id]);

  const addMenu = (e: MouseEvent, index: number) => {
    const free = splitCandidates(split.cells, blocks);
    const items: MenuItem[] =
      free.length > 0
        ? free.map((b) => ({ label: `加入「${b.name}」`, onSelect: () => put(index, b.id) }))
        : [{ label: blocks.length > 1 ? "每個工作區塊都已經在格子裡了" : "這個 workspace 還沒有其他工作區塊", disabled: true, onSelect: () => {} }];
    setMenu(menuAt(e, items));
  };

  const dragLine = (e: ReactPointerEvent, line: Line) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const box = area.current?.getBoundingClientRect();
    if (!box) return;
    let last = current.current;
    setDragging(true);
    const move = (ev: PointerEvent) => {
      const at = line.axis === "x" ? ((ev.clientX - box.left) / box.width) * 1000 : ((ev.clientY - box.top) / box.height) * 1000;
      last = { ...current.current, lines: moveLine(current.current.layout, current.current.lines, line.index, at) };
      current.current = last;
      setDraft(last);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setDragging(false);
      void save(last);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  /** Carry a cell by its title to another: the two change places. */
  const carry = (e: ReactPointerEvent, from: number) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    const start = { x: e.clientX, y: e.clientY };
    let over: number | null = null;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 6) return;
      moved = true;
      const at = cellAt(ev.clientX, ev.clientY);
      over = at !== null && at !== from ? at : null;
      setCarried({ from, over });
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setCarried(null);
      if (over !== null) put(over, current.current.cells[from]);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const rects = cellRects(split.layout, split.lines);
  const shownCount = split.cells.filter(Boolean).length;

  return (
    <section className="block-view">
      <header className="block-header">
        <span className="block-icon">
          <KindIcon kind={block.kind} />
        </span>
        <h1>{block.name}</h1>
        <span className="block-meta">
          <span className="meta-cwd">{shownCount > 0 ? `${shownCount} 個區塊` : ""}</span>
        </span>
        <span className="layout-picker" role="radiogroup" aria-label="版型">
          {LAYOUTS.map((l) => (
            <button
              key={l.id}
              className={`ghost${l.id === split.layout ? " is-on" : ""}`}
              role="radio"
              aria-checked={l.id === split.layout}
              aria-label={l.label}
              title={l.label}
              onClick={() => l.id !== split.layout && void save({ layout: l.id, cells: refitCells(current.current.cells, l.id), lines: l.lines })}
            >
              <LayoutPicture id={l.id} />
            </button>
          ))}
        </span>
        <button className="ghost" onClick={() => openBlockDialog({ block })}>
          設定
        </button>
      </header>
      <div ref={area} className={`split-area${dragging ? " is-dragging" : ""}${carried ? " is-carrying" : ""}`}>
        {rects.map((r, index) => {
          const shown = blocks.find((b) => b.id === split.cells[index]);
          return (
            <div
              // The block is the key, so what it shows moves with it from cell to cell.
              key={shown ? shown.id : `empty-${index}`}
              className={`split-cell${front === index ? " is-front" : ""}${carried?.over === index ? " is-over" : ""}${carried?.from === index ? " is-carried" : ""}`}
              data-index={index}
              data-block={shown?.id}
              style={{ left: percent(r.x), top: percent(r.y), width: percent(r.w), height: percent(r.h) }}
              onPointerDownCapture={() => {
                setFront(index);
                if (shown) useSessions.getState().attend(shown.id);
              }}
            >
              {shown ? (
                <>
                  <div className="pane-title" onPointerDown={(e) => carry(e, index)}>
                    <span className="block-icon">
                      <KindIcon kind={shown.kind} />
                    </span>
                    <span className="pane-name">{shown.name}</span>
                    <button
                      className="ghost pane-close pane-alone"
                      aria-label={`單獨顯示「${shown.name}」`}
                      title="到這個工作區塊自己的畫面"
                      onClick={() => {
                        const ws = activeWorkspace(useStore.getState().config);
                        if (ws) void selectBlock(ws.id, shown.id);
                      }}
                    >
                      <IconExpand />
                    </button>
                    <button
                      className="ghost pane-close"
                      aria-label={`把「${shown.name}」移出格子`}
                      title="移出格子（工作區塊還在，程式也繼續執行）"
                      onClick={() => void save({ ...current.current, cells: current.current.cells.map((c, i) => (i === index ? "" : c)) })}
                    >
                      <IconClose />
                    </button>
                  </div>
                  <div className="pane-body">
                    <BlockView block={shown} />
                  </div>
                </>
              ) : (
                <div className="placeholder split-empty">
                  <p>這一格是空的。把左側的工作區塊拖進來，或</p>
                  <div className="placeholder-actions">
                    <button className="primary" onClick={(e) => addMenu(e, index)}>
                      加入區塊
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {dragLines(split.layout, split.lines).map((line) => (
          <div
            key={line.index}
            className={`split-line line-${line.axis}`}
            role="separator"
            aria-orientation={line.axis === "x" ? "vertical" : "horizontal"}
            style={
              line.axis === "x"
                ? { left: percent(line.at), top: percent(line.from), height: percent(line.to - line.from) }
                : { top: percent(line.at), left: percent(line.from), width: percent(line.to - line.from) }
            }
            onPointerDown={(e) => dragLine(e, line)}
          />
        ))}
      </div>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </section>
  );
}
