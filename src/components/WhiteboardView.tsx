/** A whiteboard block: a drawing kept in a file, saved as it is changed. */
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import { api, errorMessage, isAppError, type Block } from "../lib/api";
import { parseScene, registerFlush } from "../lib/board";
import { AGENT_LABEL } from "../lib/attention";
import { commandLabel } from "../lib/presets";
import {
  AFTER_PICTURE_MS,
  asTyped,
  BEFORE_ENTER_MS,
  ENTER,
  lastTarget,
  PASTE_PICTURE,
  rememberAtOnce,
  rememberTarget,
  sendsAtOnce,
  takesPictures,
  WORDS_MOST,
} from "../lib/send";
import { useSessions } from "../state/sessions";
import { activeWorkspace, allBlocks, useStore } from "../state/store";
import { Modal } from "./Dialogs";
import type { Picture, Region } from "./WhiteboardCanvas";
import { KindIcon } from "./icons";

// The drawing component is large: it is fetched when a whiteboard is first shown.
const Canvas = lazy(() => import("./WhiteboardCanvas"));

/**
 * Over the drawing while a rectangle to copy is marked: drag to mark it, let
 * go to take it; Esc, or a click without dragging, gives it up.
 */
function RegionPicker({ hint, onDone }: { hint: string; onDone: (region: Region | null) => void }) {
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
        <p className="region-hint">{hint}</p>
      )}
    </div>
  );
}

/** What is filled in when a drawing is given to an agent. */
interface SendDraft {
  chosen: string | null;
  words: string;
  /** A rectangle marked on the drawing to give instead of what is selected. */
  region: Region | null;
}

const NO_DRAFT: SendDraft = { chosen: null, words: "", region: null };

/**
 * Whom to give the drawing to, and what to say with it. Only the CLI blocks of
 * this workspace whose program is running are offered.
 */
function SendDialog({
  board,
  draft,
  onSend,
  onMark,
  onClose,
}: {
  board: Block;
  /** What was already filled in, when the dialog comes back from marking a rectangle. */
  draft: SendDraft;
  onSend: (target: Block, words: string, region: Region | null, atOnce: boolean) => void;
  /** Leave the dialog to mark a rectangle on the drawing, keeping what is filled in. */
  onMark: (draft: SendDraft) => void;
  onClose: () => void;
}) {
  const config = useStore((s) => s.config);
  const sessions = useSessions((s) => s.sessions);
  const agents = useSessions((s) => s.agents);
  const targets = (activeWorkspace(config)?.projects ?? [])
    .flatMap((p) => p.blocks)
    .filter((b) => b.kind === "cli" && sessions[b.id]?.running);
  const [chosen, setChosen] = useState(() => draft.chosen ?? lastTarget(board.id));
  const [words, setWords] = useState(draft.words);
  const [region, setRegion] = useState(draft.region);
  /** Enter is pressed for the user. Only ever for Claude Code: on a command line the words would be run. */
  const [atOnce, setAtOnce] = useState(sendsAtOnce);
  const target = targets.find((b) => b.id === chosen) ?? targets[0];
  const plain = target ? !takesPictures(sessions[target.id]?.command ?? "") : false;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!target || (plain && !asTyped(words))) return;
    onSend(target, asTyped(words), plain ? null : region, !plain && atOnce);
  };

  if (!target) {
    return (
      <Modal title="送給 agent" onClose={onClose}>
        <p>這個 workspace 沒有執行中的 CLI 區塊。</p>
        <p className="muted">先啟動要收圖的 agent，再回來送。</p>
        <div className="modal-actions">
          <button type="button" className="primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="送給 agent" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="field">
          <span>送給</span>
          <div className="send-targets" role="radiogroup" aria-label="送給">
            {targets.map((b) => (
              <label key={b.id} className={`send-target${b.id === target.id ? " is-chosen" : ""}`}>
                <input type="radio" name="send-target" checked={b.id === target.id} onChange={() => setChosen(b.id)} />
                <strong>{b.name}</strong>
                <span className="muted">
                  {commandLabel(sessions[b.id]?.command ?? "")}
                  {agents[b.id] ? `・${AGENT_LABEL[agents[b.id].state]}` : ""}
                </span>
              </label>
            ))}
          </div>
        </div>
        {!plain && (
          <div className="field">
            <span>圖片</span>
            <div className="send-picture">
              <span>{region ? `框選的範圍（${Math.round(region.width)} × ${Math.round(region.height)}）` : "選取的圖形；沒有選取就是整張白板"}</span>
              <button type="button" onClick={() => onMark({ chosen: target.id, words, region })}>
                {region ? "重新框選…" : "框選範圍…"}
              </button>
              {region && (
                <button type="button" onClick={() => setRegion(null)}>
                  不框選
                </button>
              )}
            </div>
          </div>
        )}
        <label className="field">
          <span>要說的話{plain ? "" : "（可不填）"}</span>
          <input
            autoFocus
            value={words}
            maxLength={WORDS_MOST}
            spellCheck={false}
            placeholder="例如：照這張圖實作，用列舉狀態機"
            onChange={(e) => setWords(e.target.value)}
          />
        </label>
        <p className={plain ? "notice" : "muted"}>
          {plain
            ? `「${target.name}」不是 Claude Code，圖片對它沒有意義：只會把這句話打進去，不貼圖片。`
            : atOnce
              ? "圖片會放進剪貼簿，再貼到它的輸入列，接著打上這句話，然後替你按 Enter 送出。"
              : "圖片會放進剪貼簿，再貼到它的輸入列，接著打上這句話。不會替你按 Enter。"}
        </p>
        {!plain && (
          <label className="send-at-once">
            <input type="checkbox" checked={atOnce} onChange={(e) => {
                // Kept at once: the dialog is left and come back to when a rectangle is marked.
                rememberAtOnce(e.target.checked);
                setAtOnce(e.target.checked);
              }}
            />
            <span>直接送出，不必再到那個區塊按 Enter</span>
          </label>
        )}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={plain && !asTyped(words)}>
            {!plain && atOnce ? "送出" : "送到輸入列"}
          </button>
        </div>
      </form>
    </Modal>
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
  /** Whom the drawing is given to is being asked. */
  const [sending, setSending] = useState(false);
  /** What the dialog holds while a rectangle to give is marked; null when none is being marked. */
  const [marking, setMarking] = useState<SendDraft | null>(null);
  const [draft, setDraft] = useState<SendDraft>(NO_DRAFT);
  /** The name of the block the drawing was just given to. */
  const [sentTo, setSentTo] = useState<string | null>(null);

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
    toImage: null as ((fitted?: boolean) => Promise<Picture | null>) | null,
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
      const image = region ? await work.current.toRegion?.(region) : (await work.current.toImage?.())?.image;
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

  /** Ask whom to give the drawing to; said at once when there is nothing to give. */
  const askToSend = () => {
    if ((work.current.canvas?.getSceneElements().length ?? 0) === 0) {
      useStore.getState().setError("白板上還沒有東西可以送。");
      return;
    }
    useStore.getState().setError(null);
    setPicking(false);
    setDraft(NO_DRAFT);
    setSending(true);
  };

  /**
   * Give the drawing (what is selected, or all of it) and a few words to the
   * program in a block: the picture goes on the clipboard and the program is
   * asked to paste it, as the user would by hand; then the words are typed.
   * Enter is left to the user unless they asked for it to be pressed.
   */
  const send = async (target: Block, words: string, region: Region | null, atOnce: boolean) => {
    setSending(false);
    const setError = useStore.getState().setError;
    try {
      const session = useSessions.getState().sessions[target.id];
      if (!session?.running) {
        setError(`「${target.name}」已經結束，沒有送達。`);
        return;
      }
      let shrunk = false;
      if (takesPictures(session.command)) {
        const marked = region ? await work.current.toRegion?.(region) : null;
        const picture = marked ? { image: marked, shrunk: false } : await work.current.toImage?.(true);
        if (!picture) {
          setError("白板上還沒有東西可以送。");
          return;
        }
        shrunk = picture.shrunk;
        await navigator.clipboard.write([new ClipboardItem({ "image/png": picture.image })]);
        await api.sessionWrite(session.id, PASTE_PICTURE);
        // The program reads the clipboard itself: the words follow once it has had the time.
        if (words) await new Promise((done) => window.setTimeout(done, AFTER_PICTURE_MS));
      }
      if (words) await api.sessionWrite(session.id, words);
      if (atOnce && takesPictures(session.command)) {
        // Not before the agent has the picture: Enter any sooner would send the words without it.
        await new Promise((done) => window.setTimeout(done, BEFORE_ENTER_MS));
        await api.sessionWrite(session.id, ENTER);
      }
      rememberTarget(block.id, target.id);
      setError(null);
      useStore.getState().setNotice(shrunk ? "選取的範圍很大，圖片已縮小後送出。" : null);
      setSentTo(atOnce ? `已送出給 ${target.name}` : `已送到 ${target.name}`);
      window.setTimeout(() => work.current.alive && setSentTo(null), 2400);
    } catch (e) {
      setError(`沒有送達「${target.name}」：${errorMessage(e)}`);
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
        <button
          className="ghost send-button"
          disabled={phase.type !== "ready"}
          title="把白板（有選取就只有選取的部分）和一句話送到 agent 的輸入列；不會替你按 Enter"
          onClick={askToSend}
        >
          {sentTo ?? "送給 agent"}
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
          {/* Outside the drawing: a window on a windows block is not where the whole screen is measured from. */}
          {sending &&
            createPortal(
              <SendDialog
                board={block}
                draft={draft}
                onSend={(target, words, region, atOnce) => void send(target, words, region, atOnce)}
                onMark={(held) => {
                  setSending(false);
                  setMarking(held);
                }}
                onClose={() => setSending(false)}
              />,
              document.body,
            )}
          {marking && (
            <RegionPicker
              hint="拖曳出要送給 agent 的範圍，Esc 回到上一步"
              onDone={(region) => {
                // Back to the dialog either way: with the new rectangle, or as it was.
                setDraft({ ...marking, region: region ?? marking.region });
                setMarking(null);
                setSending(true);
              }}
            />
          )}
          {picking && (
            <RegionPicker
              hint="拖曳出要複製的範圍，Esc 取消"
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
