/** A directory block: the folder's tree on the left, a read-only preview of the chosen file on the right. */
import {
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, errorMessage, type Block, type Entry, type Preview } from "../lib/api";
import {
  canMoveInto,
  formatSize,
  isMarkdown,
  norm,
  parentOf,
  resolveRelative,
  samePath,
  visibleRows,
} from "../lib/filetree";
import { useDirs, type DirState } from "../state/dirs";
import {
  copyPath,
  deleteEntry,
  followLink,
  moveEntry,
  moveEntryElsewhere,
  newFile,
  newFolder,
  openEntry,
  renameEntry,
  revealEntry,
} from "../state/fileActions";
import { useStore } from "../state/store";
import { IconChevron, IconFile, IconFolder, KindIcon } from "./icons";
import { Watching } from "../lib/watching";
import { ContextMenu, menuAt, type MenuItem, type MenuState } from "./Menu";

interface DragState {
  entry: Entry;
  x: number;
  y: number;
  /** The folder it would land in; null for nowhere. */
  target: string | null;
}

function Tree({ block, state }: { block: Block; state: DirState }) {
  const dirs = useDirs.getState();
  /** Watched, not worked in: files are looked at, never made, renamed, moved or deleted. */
  const watching = useContext(Watching);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const box = useRef<HTMLDivElement>(null);
  /** A drag just ended: the click that follows it is not a choice. */
  const justDragged = useRef(false);

  const rows = visibleRows(state.root, state.children, state.expanded);
  const open = new Set(state.expanded.map(norm));
  const selected = state.selected;

  const choose = (entry: Entry) => {
    dirs.select(block.id, entry);
    if (entry.isDir) void dirs.toggle(block.id, entry.path);
  };

  const entryMenu = (e: MouseEvent, entry: Entry) => {
    dirs.select(block.id, entry);
    const items: MenuItem[] = watching
      ? []
      : entry.isDir
      ? [
          { label: "新增檔案…", onSelect: () => void newFile(block.id, entry.path) },
          { label: "新增資料夾…", onSelect: () => void newFolder(block.id, entry.path) },
        ]
      : [{ label: "用預設程式開啟", onSelect: () => void openEntry(block.id, entry.path) }];
    setMenu(
      menuAt(e, [
        ...items,
        { label: "在檔案總管顯示", onSelect: () => void revealEntry(block.id, entry.path) },
        { label: "複製路徑", onSelect: () => void copyPath(entry.path) },
        ...(watching
          ? []
          : [
              { label: "重新命名…", onSelect: () => void renameEntry(block.id, entry) },
              { label: "搬移到…", onSelect: () => void moveEntryElsewhere(block.id, entry, state.root) },
              { label: "刪除…", danger: true, onSelect: () => void deleteEntry(block.id, entry) },
            ]),
      ]),
    );
  };

  /** Right-clicking the empty part of the tree: the block's folder itself. */
  const rootMenu = (e: MouseEvent) =>
    setMenu(
      menuAt(e, [
        ...(watching
          ? []
          : [
              { label: "新增檔案…", onSelect: () => void newFile(block.id, state.root) },
              { label: "新增資料夾…", onSelect: () => void newFolder(block.id, state.root) },
            ]),
        { label: "在檔案總管顯示", onSelect: () => void revealEntry(block.id, state.root) },
        { label: "重新整理", onSelect: () => void dirs.refresh(block.id) },
      ]),
    );

  /** The folder a drop at this point would go into. */
  const folderAt = (x: number, y: number): string | null => {
    const el = document.elementFromPoint(x, y);
    if (!el || !box.current?.contains(el)) return null;
    const row = el.closest<HTMLElement>("[data-path]");
    if (!row) return state.root;
    const path = row.dataset.path as string;
    return row.dataset.dir === "true" ? path : parentOf(path);
  };

  const startDrag = (e: ReactPointerEvent, entry: Entry) => {
    if (e.button !== 0 || watching) return;
    const start = { x: e.clientX, y: e.clientY };
    let moving = false;
    let target: string | null = null;

    const move = (ev: PointerEvent) => {
      if (!moving && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 6) return;
      moving = true;
      const dir = folderAt(ev.clientX, ev.clientY);
      target = dir !== null && canMoveInto(entry.path, dir) ? dir : null;
      setDrag({ entry, x: ev.clientX, y: ev.clientY, target });
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
      setDrag(null);
      if (!moving) return;
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
      if (target !== null) void moveEntry(block.id, entry, target);
    };
    const cancel = () => {
      target = null;
      end();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const at = selected ? rows.findIndex((r) => samePath(r.entry.path, selected.path)) : -1;
    const go = (index: number) => {
      const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
      if (row) dirs.select(block.id, row.entry);
    };
    const isOpen = selected?.isDir && open.has(norm(selected.path));
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at < 0 ? 0 : at - 1);
    else if (e.key === "ArrowRight" && selected?.isDir && !isOpen) void dirs.toggle(block.id, selected.path);
    else if (e.key === "ArrowLeft" && isOpen) void dirs.toggle(block.id, selected.path);
    else if (e.key === "Enter" && selected?.isDir) void dirs.toggle(block.id, selected.path);
    else if (e.key === "F2" && selected && !watching) void renameEntry(block.id, selected);
    else if (e.key === "Delete" && selected && !watching) void deleteEntry(block.id, selected);
    else return;
    e.preventDefault();
  };

  // Keep the chosen row in view when it is reached with the keyboard.
  useEffect(() => {
    box.current?.querySelector(".file-row.is-selected")?.scrollIntoView({ block: "nearest" });
  }, [selected?.path]);

  const dropOnRoot = drag?.target != null && samePath(drag.target, state.root);

  return (
    <>
    <div
      ref={box}
      className={`file-tree${drag ? " is-dragging" : ""}${dropOnRoot ? " is-drop" : ""}`}
      role="tree"
      aria-label={`${block.name} 的檔案`}
      tabIndex={0}
      onKeyDown={onKey}
      onContextMenu={rootMenu}
    >
      {rows.length === 0 && state.children[state.root] && <p className="tree-note">這個資料夾是空的。</p>}
      {rows.map(({ entry, depth }) => {
        const isOpen = entry.isDir && open.has(norm(entry.path));
        const isSelected = selected !== null && samePath(selected.path, entry.path);
        const isDrop = drag?.target != null && entry.isDir && samePath(drag.target, entry.path);
        const error = isOpen ? state.errors[entry.path] : undefined;
        const empty = isOpen && state.children[entry.path]?.length === 0;
        return (
          <div key={entry.path}>
            <div
              className={`file-row${isSelected ? " is-selected" : ""}${isDrop ? " is-drop" : ""}${
                drag?.entry.path === entry.path ? " is-dragged" : ""
              }`}
              role="treeitem"
              aria-selected={isSelected}
              aria-expanded={entry.isDir ? isOpen : undefined}
              data-path={entry.path}
              data-dir={entry.isDir}
              title={entry.path}
              style={{ paddingLeft: 8 + depth * 16 }}
              onPointerDown={(e) => startDrag(e, entry)}
              onClick={() => !justDragged.current && choose(entry)}
              onContextMenu={(e) => entryMenu(e, entry)}
            >
              <span className="file-twist">{entry.isDir && <IconChevron open={isOpen} />}</span>
              <span className="file-icon">{entry.isDir ? <IconFolder /> : <IconFile />}</span>
              <span className="file-name">{entry.name}</span>
            </div>
            {error && (
              <p className="tree-note is-error" style={{ paddingLeft: 30 + (depth + 1) * 16 }}>
                {error}
              </p>
            )}
            {empty && (
              <p className="tree-note" style={{ paddingLeft: 30 + (depth + 1) * 16 }}>
                空的
              </p>
            )}
          </div>
        );
      })}
    </div>
      {drag && (
        <div className="drag-ghost" style={{ left: drag.x + 12, top: drag.y + 8 }}>
          {drag.entry.name}
        </div>
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </>
  );
}

/** A picture from the block's folder, read through Flurry; pictures from the web are not fetched. */
function LocalImage({ blockId, path, alt }: { blockId: string; path: string | null; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(path === null);

  useEffect(() => {
    if (path === null) return;
    let made: string | null = null;
    let cancelled = false;
    setFailed(false);
    Promise.all([api.filePreview(blockId, path), api.fileImage(blockId, path)])
      .then(([info, bytes]) => {
        if (cancelled) return;
        made = URL.createObjectURL(new Blob([bytes], { type: info.mime ?? "application/octet-stream" }));
        setUrl(made);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [blockId, path]);

  if (failed) return <span className="image-missing">［圖片：{alt || "無法顯示"}］</span>;
  if (!url) return null;
  return <img src={url} alt={alt} />;
}

function MarkdownBody({ blockId, path, text }: { blockId: string; path: string; text: string }) {
  const link = ({ href, children }: ComponentPropsWithoutRef<"a">) => {
    const target = href ? resolveRelative(path, href) : null;
    return (
      <a
        href={href}
        title={href}
        onClick={(e) => {
          e.preventDefault();
          if (href) void followLink(blockId, href, target);
        }}
      >
        {children}
      </a>
    );
  };
  const image = ({ src, alt }: ComponentPropsWithoutRef<"img">) => (
    <LocalImage blockId={blockId} path={typeof src === "string" ? resolveRelative(path, src) : null} alt={alt ?? ""} />
  );
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: link, img: image }}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

type Loaded = { path: string; preview: Preview; imageUrl: string | null } | { path: string; error: string };

function PreviewPane({ block, entry, tick }: { block: Block; entry: Entry; tick: number }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** Markdown as it is written, instead of as it reads. */
  const [raw, setRaw] = useState(false);
  const [dimensions, setDimensions] = useState<string | null>(null);

  /** The picture on screen; let go of when another takes its place. */
  const shownUrl = useRef<string | null>(null);
  const show = (next: Loaded) => {
    const old = shownUrl.current;
    shownUrl.current = "imageUrl" in next ? next.imageUrl : null;
    setLoaded(next);
    if (old) URL.revokeObjectURL(old);
  };
  useEffect(() => () => void (shownUrl.current && URL.revokeObjectURL(shownUrl.current)), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const preview = await api.filePreview(block.id, entry.path);
        let imageUrl: string | null = null;
        if (preview.kind === "image") {
          const bytes = await api.fileImage(block.id, entry.path);
          if (cancelled) return;
          imageUrl = URL.createObjectURL(new Blob([bytes], { type: preview.mime ?? "application/octet-stream" }));
        }
        if (cancelled) {
          if (imageUrl) URL.revokeObjectURL(imageUrl);
          return;
        }
        show({ path: entry.path, preview, imageUrl });
      } catch (e) {
        if (!cancelled) show({ path: entry.path, error: errorMessage(e) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [block.id, entry.path, tick]);

  useEffect(() => {
    setRaw(false);
    setDimensions(null);
  }, [entry.path]);

  // What is shown belongs to the chosen file; until it is read, nothing does.
  const current = loaded && loaded.path === entry.path ? loaded : null;
  const preview = current && "preview" in current ? current.preview : null;
  const markdown = isMarkdown(entry.name) && preview?.kind === "text";
  const facts = [
    preview ? formatSize(preview.size) : null,
    dimensions,
    preview && preview.modified > 0 ? new Date(preview.modified).toLocaleString("zh-TW", { hour12: false }) : null,
  ].filter(Boolean);

  let body;
  if (!current) {
    body = <div className="placeholder" />;
  } else if ("error" in current) {
    body = (
      <div className="placeholder" role="alert">
        <h2>無法預覽</h2>
        <p>{current.error}</p>
      </div>
    );
  } else if (current.preview.kind === "text") {
    const text = current.preview.text ?? "";
    body =
      markdown && !raw ? (
        <MarkdownBody blockId={block.id} path={entry.path} text={text} />
      ) : text === "" ? (
        <div className="placeholder">
          <p>這個檔案是空的。</p>
        </div>
      ) : (
        <pre className="code-text">{text}</pre>
      );
  } else if (current.preview.kind === "image" && current.imageUrl) {
    body = (
      <div className="image-view">
        <img
          src={current.imageUrl}
          alt={entry.name}
          onLoad={(e) => setDimensions(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)}
        />
      </div>
    );
  } else {
    body = (
      <div className="placeholder">
        <h2>{current.preview.kind === "large" ? "檔案太大，不在這裡顯示" : "這種檔案無法預覽"}</h2>
        <p>可以用它的預設程式開啟。</p>
        <div className="placeholder-actions">
          <button className="primary" onClick={() => void openEntry(block.id, entry.path)}>
            用預設程式開啟
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="preview">
      <header className="preview-header">
        <span className="preview-name" title={entry.path}>
          {entry.name}
        </span>
        <span className="preview-facts">{facts.join("　·　")}</span>
        {markdown && (
          <button className="ghost" aria-pressed={raw} onClick={() => setRaw(!raw)}>
            {raw ? "顯示排版" : "顯示原始文字"}
          </button>
        )}
        <button className="ghost" onClick={() => void openEntry(block.id, entry.path)}>
          用預設程式開啟
        </button>
      </header>
      <div className="preview-body">{body}</div>
    </div>
  );
}

function FolderPane({ block, entry, state }: { block: Block; entry: Entry; state: DirState }) {
  const count = state.children[entry.path]?.length;
  return (
    <div className="preview">
      <header className="preview-header">
        <span className="preview-name" title={entry.path}>
          {entry.name}
        </span>
        <span className="preview-facts">{count === undefined ? "資料夾" : `資料夾　·　${count} 個項目`}</span>
        <button className="ghost" onClick={() => void revealEntry(block.id, entry.path)}>
          在檔案總管顯示
        </button>
      </header>
      <div className="placeholder">
        <p>選一個檔案，在這裡預覽它的內容。</p>
      </div>
    </div>
  );
}

export function DirectoryView({ block }: { block: Block }) {
  const state = useDirs((s) => s.dirs[block.id]);
  const watching = useContext(Watching);
  const openBlockDialog = useStore((s) => s.openBlockDialog);

  useEffect(() => {
    const dirs = useDirs.getState();
    void dirs.open(block.id, block.cwd).then(() => api.dirWatch(block.id).catch(() => {}));
    return () => void api.dirUnwatch(block.id).catch(() => {});
  }, [block.id, block.cwd]);

  const ready = state !== undefined && state.root === block.cwd;
  const rootError = ready ? state.errors[state.root] : undefined;
  const selected = ready ? state.selected : null;
  /** Where new things go: the chosen folder, or the folder of the chosen file. */
  const here = selected ? (selected.isDir ? selected.path : parentOf(selected.path)) : block.cwd;

  return (
    <section className="block-view">
      <header className="block-header">
        <span className="block-icon">
          <KindIcon kind={block.kind} />
        </span>
        <h1>{block.name}</h1>
        <span className="block-meta" title={block.cwd}>
          <span className="meta-cwd">{block.cwd}</span>
        </span>
        {!watching && (
          <button className="ghost" disabled={!ready || Boolean(rootError)} onClick={() => void newFile(block.id, here)}>
            新增檔案
          </button>
        )}
        {!watching && (
          <button className="ghost" disabled={!ready || Boolean(rootError)} onClick={() => void newFolder(block.id, here)}>
            新增資料夾
          </button>
        )}
        <button className="ghost" disabled={!ready} onClick={() => void useDirs.getState().refresh(block.id)}>
          重新整理
        </button>
        {!watching && (
          <button className="ghost" onClick={() => openBlockDialog({ block })}>
            設定
          </button>
        )}
      </header>
      {!ready ? (
        <div className="placeholder" />
      ) : rootError ? (
        <div className="placeholder" role="alert">
          <h2>無法顯示這個資料夾</h2>
          <p>{rootError}</p>
          <p className="muted">{block.cwd}</p>
          <div className="placeholder-actions">
            <button className="primary" onClick={() => void useDirs.getState().refresh(block.id)}>
              重試
            </button>
            <button onClick={() => openBlockDialog({ block })}>修改設定</button>
          </div>
        </div>
      ) : (
        <div className="directory">
          <Tree block={block} state={state} />
          {selected === null ? (
            <div className="preview">
              <div className="placeholder">
                <p>從左邊選一個檔案，在這裡預覽它的內容。</p>
              </div>
            </div>
          ) : selected.isDir ? (
            <FolderPane block={block} entry={selected} state={state} />
          ) : (
            <PreviewPane block={block} entry={selected} tick={state.previewTick} />
          )}
        </div>
      )}
    </section>
  );
}
