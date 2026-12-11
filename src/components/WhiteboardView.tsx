/** A whiteboard block: a drawing kept in a file, saved as it is changed. */
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { api, errorMessage, isAppError, type Block } from "../lib/api";
import { parseScene, registerFlush } from "../lib/board";
import { allBlocks, useStore } from "../state/store";
import type { Region } from "./WhiteboardCanvas";
import { KindIcon } from "./icons";

// The drawing component is large: it is fetched when a whiteboard is first shown.
const Canvas = lazy(() => import("./WhiteboardCanvas"));

/**
 * Over the drawing while a rectangle to copy is marked: drag to mark it, let
 * go to take it; Esc, or a click without dragging, gives it up.
 */
function RegionPicker({ onDone }: { onDone: (region: Region | null) => void }) {
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onDone(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onDone]);
  const at = holder.current?.getBoundingClientRect();
  return (
    <div
      ref={holder}
      className="region-picker"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setBox({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY });
      }}
      onPointerMove={(e) => box && setBox({ ...box, x1: e.clientX, y1: e.clientY })}
      onPointerUp={() => {
        if (!box) return;
        const region = { x: Math.min(box.x0, box.x1), y: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) };
        onDone(region.width >= 6 && region.height >= 6 ? region : null);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onDone(null);
      }}
    >
      {box && at ? (
        <div
          className="region-box"
          style={{
            left: Math.min(box.x0, box.x1) - at.left,
            top: Math.min(box.y0, box.y1) - at.top,
            width: Math.abs(box.x1 - box.x0),
            height: Math.abs(box.y1 - box.y0),
          }}
        />
      ) : (
        <p className="region-hint">拖曳出要複製的範圍，Esc 取消</p>
      )}
    </div>
  );
}

/** How long after the last change the drawing is saved. */
const SAVE_AFTER_MS = 700;
/** How often the file is checked for changes by other programs. */
const CHECK_EVERY_MS = 2000;

type Phase =
  | { type: "loading" }
  | { type: "ready"; initial: ExcalidrawInitialDataState; key: number }
  | { type: "error"; message: string; missing: boolean };

type SaveState = "saved" | "pending" | "saving" | "failed";

const SAVE_LABEL: Record<SaveState, string> = {
  saved: "已儲存",
  pending: "尚未儲存",
  saving: "儲存中…",
  failed: "儲存失敗",
};

export function WhiteboardView({ block }: { block: Block }) {
  const openBlockDialog = useStore((s) => s.openBlockDialog);
  const [phase, setPhase] = useState<Phase>({ type: "loading" });
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  /** Another program changed the file while there were changes here. */
  const [conflict, setConflict] = useState(false);
  /** The picture was just put on the clipboard. */
  const [copied, setCopied] = useState(false);
  /** A rectangle to copy is being marked on the drawing. */
  const [picking, setPicking] = useState(false);

  /** What changes without the screen needing to follow. */
  const work = useRef({
    /** The file's change time as last read or written; null before the first read. */
    mtime: null as number | null,
    /** The text last read from or written to the file. */
    saved: "",
    /** What the drawing looked like when it was last found unchanged. */
    signature: "",
    dirty: false,
    conflict: false,
    /** Set while the file is being read or written, so the two do not cross. */
    busy: false,
    timer: 0 as number,
    loads: 0,
    canvas: null as ExcalidrawImperativeAPI | null,
    /** Turns the drawing on screen into the text of its file; set once the component is there. */
    serialize: null as (() => string) | null,
    toImage: null as (() => Promise<Blob | null>) | null,
    toRegion: null as ((region: Region) => Promise<Blob | null>) | null,
    alive: true,
  });

  const load = useCallback(async () => {
    const w = work.current;
    window.clearTimeout(w.timer);
    w.busy = true;
    try {
      const file = await api.boardRead(block.id);
      if (!w.alive) return;
      const scene = parseScene(file.content);
      w.mtime = file.mtime;
      w.saved = file.content;
      w.signature = "";
      w.dirty = false;
      w.conflict = false;
      w.loads += 1;
      setConflict(false);
      setSaveError(null);
      setSaveState("saved");
      setPhase({
        type: "ready",
        key: w.loads,
        initial: { ...scene, scrollToContent: true } as unknown as ExcalidrawInitialDataState,
      });
    } catch (e) {
      if (!w.alive) return;
      w.canvas = null;
      w.serialize = null;
      w.toImage = null;
      w.toRegion = null;
      setPhase({ type: "error", message: errorMessage(e), missing: isAppError(e) && e.kind === "not_found" });
    } finally {
      w.busy = false;
    }
  }, [block.id]);

  /** Write the drawing if it has changed. `force` writes over another program's change. */
  const save = useCallback(
    async (force = false) => {
      const w = work.current;
      window.clearTimeout(w.timer);
      if (!w.serialize || w.busy || (!w.dirty && !force) || (w.conflict && !force)) return;
      const content = w.serialize();
      if (content === w.saved && !force) {
        w.dirty = false;
        if (w.alive) setSaveState("saved");
        return;
      }
      w.busy = true;
      w.dirty = false;
      if (w.alive) setSaveState("saving");
      try {
        w.mtime = await api.boardWrite(block.id, content, force ? null : w.mtime);
        w.saved = content;
        w.conflict = false;
        if (w.alive) {
          setConflict(false);
          setSaveError(null);
          setSaveState(w.dirty ? "pending" : "saved");
        }
      } catch (e) {
        w.dirty = true;
        if (isAppError(e) && e.kind === "conflict") {
          w.conflict = true;
          if (w.alive) setConflict(true);
        } else if (w.alive) {
          setSaveError(errorMessage(e));
        }
        if (w.alive) setSaveState("failed");
      } finally {
        w.busy = false;
        // A change made while this was being written is saved next.
        if (w.dirty && !w.conflict && w.alive) w.timer = window.setTimeout(() => void save(), SAVE_AFTER_MS);
      }
    },
    [block.id],
  );

  /** The component reports every change, and much that is not one (the pointer moving). */
  const changed = useCallback(
    (signature: string) => {
      const w = work.current;
      if (w.signature === "") {
        // The first report after reading the file: the drawing as it was read.
        w.signature = signature;
        return;
      }
      if (signature === w.signature) return;
      w.signature = signature;
      w.dirty = true;
      setSaveState((s) => (s === "saving" ? s : "pending"));
      window.clearTimeout(w.timer);
      if (!w.conflict) w.timer = window.setTimeout(() => void save(), SAVE_AFTER_MS);
    },
    [save],
  );

  // Read the file when the block comes on screen, or is pointed at another file.
  useEffect(() => {
    const w = work.current;
    w.alive = true;
    w.mtime = null;
    setPhase({ type: "loading" });
    void load();
    const off = registerFlush(block.id, () => save());
    return () => {
      off();
      w.alive = false;
      w.canvas = null;
      w.serialize = null;
      w.toImage = null;
      w.toRegion = null;
    };
  }, [block.id, block.cwd, block.file, load, save]);

  // Leaving the block: what is not saved yet is saved now. A layout effect,
  // because its cleanup runs while the drawing component can still be asked
  // for the drawing. Not when the block was pointed at another file: this
  // drawing does not belong there.
  useLayoutEffect(
    () => () => {
      const now = allBlocks(useStore.getState().config).find((b) => b.id === block.id);
      if (now && now.cwd === block.cwd && now.file === block.file) void save();
    },
    [block.id, block.cwd, block.file, save],
  );

  // Follow other programs' changes to the file.
  useEffect(() => {
    const check = async () => {
      const w = work.current;
      if (w.busy || w.mtime === null || w.conflict) return;
      const mtime = await api.boardStat(block.id).catch(() => undefined);
      if (mtime === undefined || w.busy || !w.alive || mtime === w.mtime) return;
      if (mtime === null) {
        // The file was removed: the drawing on screen is written back.
        if (w.serialize) {
          w.dirty = true;
          void save(true);
        }
        return;
      }
      if (w.dirty) {
        w.conflict = true;
        setConflict(true);
        setSaveState("failed");
      } else {
        void load();
      }
    };
    const id = window.setInterval(() => void check(), CHECK_EVERY_MS);
    return () => window.clearInterval(id);
  }, [block.id, load, save]);

  /** Put the drawing, or the rectangle marked on it, on the clipboard as a picture, e.g. to paste to an agent. */
  const copyImage = async (region?: Region) => {
    try {
      const image = region ? await work.current.toRegion?.(region) : await work.current.toImage?.();
      if (!image) {
        useStore.getState().setError("白板上還沒有東西可以複製。");
        return;
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
      useStore.getState().setError(null);
      setCopied(true);
      window.setTimeout(() => work.current.alive && setCopied(false), 1600);
    } catch (e) {
      useStore.getState().setError(`無法複製圖片：${errorMessage(e)}`);
    }
  };

  /** Links in the drawing component go to the system's browser; Flurry's window stays where it is. */
  const onLink = (e: MouseEvent) => {
    const link = (e.target as HTMLElement).closest?.("a[href]");
    if (!link) return;
    const href = link.getAttribute("href") ?? "";
    if (!/^(https?:|mailto:)/i.test(href)) return;
    e.preventDefault();
    e.stopPropagation();
    void api.linkOpen(href).catch(() => {});
  };

  const path = `${block.cwd.replace(/[\\/]+$/, "")}\\${block.file}`;

  return (
    <section className="block-view">
      <header className="block-header">
        <span className="block-icon">
          <KindIcon kind={block.kind} />
        </span>
        <h1>{block.name}</h1>
        <span className="block-meta" title={path}>
          <span className="meta-cwd">{path}</span>
        </span>
        {phase.type === "ready" && (
          <span className={`status-chip${saveState === "failed" ? " is-error" : ""}`} title={saveError ?? undefined}>
            {conflict ? "尚未儲存" : SAVE_LABEL[saveState]}
          </span>
        )}
        <button
          className="ghost"
          disabled={phase.type !== "ready"}
          title="把白板複製成圖片（有選取就只複製選取的部分），可以貼給 agent 或其他程式"
          onClick={() => void copyImage()}
        >
          {copied ? "已複製" : "複製圖片"}
        </button>
        <button
          className={`ghost${picking ? " is-on" : ""}`}
          disabled={phase.type !== "ready"}
          title="在白板上拖曳出一個範圍，只把那個範圍複製成圖片"
          onClick={() => setPicking(!picking)}
        >
          框選複製
        </button>
        <button className="ghost" onClick={() => void api.boardReveal(block.id).catch(() => {})}>
          在檔案總管顯示
        </button>
        <button className="ghost" onClick={() => openBlockDialog({ block })}>
          設定
        </button>
      </header>
      {conflict && (
        <div className="banner is-warning" role="alert">
          <span>白板的檔案已被其他程式修改，而這裡也有還沒儲存的變更。要留下哪一份？</span>
          <button onClick={() => void load()}>載入檔案的版本</button>
          <button onClick={() => void save(true)}>保留這裡的版本</button>
        </div>
      )}
      {saveError && !conflict && (
        <div className="banner is-warning" role="alert">
          <span>無法儲存：{saveError}</span>
          <button onClick={() => void save(true)}>再試一次</button>
        </div>
      )}
      {phase.type === "error" ? (
        <div className="placeholder" role="alert">
          <h2>無法開啟這個白板</h2>
          <p>{phase.message}</p>
          <p className="muted">{path}</p>
          <div className="placeholder-actions">
            <button className="primary" onClick={() => void load()}>
              重試
            </button>
            <button onClick={() => openBlockDialog({ block })}>修改設定</button>
          </div>
        </div>
      ) : phase.type === "loading" ? (
        <div className="placeholder" />
      ) : (
        <div className="whiteboard" onClickCapture={onLink}>
          <Suspense fallback={<div className="placeholder" />}>
            <Canvas
              key={phase.key}
              initial={phase.initial}
              onChanged={changed}
              onReady={(canvas, serialize, toImage, toRegion) => {
                work.current.canvas = canvas;
                work.current.serialize = serialize;
                work.current.toImage = toImage;
                work.current.toRegion = toRegion;
              }}
            />
          </Suspense>
          {picking && (
            <RegionPicker
              onDone={(region) => {
                setPicking(false);
                if (region) void copyImage(region);
              }}
            />
          )}
        </div>
      )}
    </section>
  );
}
