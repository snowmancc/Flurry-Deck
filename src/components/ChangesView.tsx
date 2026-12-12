/**
 * A changes block: what has changed in a folder since the last commit, to be
 * checked before the agent is let commit. Only read: files that should not be
 * committed are given to an agent as paths, and the agent deals with them.
 */
import { useContext, useEffect, useMemo, useState, type FormEvent, type MouseEvent } from "react";
import { api, errorMessage, type Block, type ChangedFile, type Diff, type Listed } from "../lib/api";
import { AGENT_LABEL } from "../lib/attention";
import { baseName, grouped, isLarge, isNew, isSensitive, KIND_LABEL, pathsLine, seenAtLabel, type Seen } from "../lib/changes";
import { formatSize } from "../lib/filetree";
import { commandLabel } from "../lib/presets";
import { asTyped, WORDS_MOST } from "../lib/send";
import { useAnnotate } from "../lib/annotate";
import { Watching } from "../lib/watching";
import { useChanges } from "../state/changes";
import { copyPath, openEntry, revealEntry } from "../state/fileActions";
import { useSessions } from "../state/sessions";
import { activeWorkspace, useStore } from "../state/store";
import { KindIcon } from "./icons";
import { ContextMenu, menuAt, type MenuState } from "./Menu";

const TARGET_KEY = "flurry.changes.sendTo.";

function lastTarget(blockId: string): string | null {
  try {
    return localStorage.getItem(TARGET_KEY + blockId);
  } catch {
    return null;
  }
}

function rememberTarget(blockId: string, targetId: string): void {
  try {
    localStorage.setItem(TARGET_KEY + blockId, targetId);
  } catch {
    // Not remembered: the first in the list is offered next time.
  }
}

/** What changed about a file, as one says it in the list. */
function lines(file: ChangedFile): string | null {
  if (file.binary) return "已變更";
  if (file.added === null || file.removed === null) return null;
  return `+${file.added} −${file.removed}`;
}

/** A file's fingerprint: its differences are read again when it changes. */
const stamp = (f: ChangedFile) => `${f.kind}|${f.size}|${f.modified}|${f.added}|${f.removed}`;

function Row({
  file,
  seen,
  chosen,
  picked,
  watching,
  onChoose,
  onPick,
  onMenu,
}: {
  file: ChangedFile;
  seen: Seen | null;
  chosen: boolean;
  picked: boolean;
  watching: boolean;
  onChoose: () => void;
  onPick: (on: boolean) => void;
  onMenu: (e: MouseEvent) => void;
}) {
  const slash = file.path.lastIndexOf("/");
  const dir = slash >= 0 ? file.path.slice(0, slash + 1) : "";
  const fresh = isNew(file, seen);
  const count = lines(file);
  return (
    <div
      className={`change-row kind-${file.kind}${chosen ? " is-selected" : ""}${fresh ? " is-new" : ""}`}
      role="option"
      aria-selected={chosen}
      data-path={file.path}
      title={file.from ? `${file.from} → ${file.path}` : file.path}
      onClick={onChoose}
      onContextMenu={onMenu}
    >
      {!watching && (
        <input
          type="checkbox"
          className="change-pick"
          aria-label={`選取 ${file.path}`}
          checked={picked}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => onPick(e.target.checked)}
        />
      )}
      <span className={`change-kind kind-${file.kind}`}>{KIND_LABEL[file.kind]}</span>
      <span className="change-path">
        {dir && <span className="change-dir">{dir}</span>}
        <span className="change-name">{baseName(file.path)}</span>
      </span>
      <span className="change-marks">
        {fresh && <span className="mark is-new">新的</span>}
        {isSensitive(file.path) && <span className="mark is-sensitive" title="檔名看起來可能有敏感資料">敏感</span>}
        {isLarge(file) && <span className="mark is-large">大檔案</span>}
        {file.kind === "untracked" && <span className="change-size">{formatSize(file.size)}</span>}
      </span>
      {count && <span className="change-lines">{count}</span>}
    </div>
  );
}

type Shown = { stamp: string; diff: Diff } | { stamp: string; error: string };

function DiffPane({ block, file }: { block: Block; file: ChangedFile | null; }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [revealed, setRevealed] = useState(false);
  const watching = useContext(Watching);
  const sensitive = file !== null && isSensitive(file.path);
  const hidden = sensitive && !revealed;
  const now = file ? `${file.path}|${stamp(file)}` : "";

  // Each time a file is opened, what may be a secret is covered again.
  useEffect(() => setRevealed(false), [file?.path]);

  useEffect(() => {
    if (!file || hidden) return;
    let alive = true;
    api
      .changesDiff(block.id, file.path, file.from)
      .then((diff) => alive && setShown({ stamp: now, diff }))
      .catch((e) => alive && setShown({ stamp: now, error: errorMessage(e) }));
    return () => {
      alive = false;
    };
    // `now` covers the file and every change to it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block.id, now, hidden]);

  if (!file) {
    return (
      <div className="preview">
        <div className="placeholder">
          <p>從左邊選一個檔案，在這裡看它改了什麼。</p>
        </div>
      </div>
    );
  }

  const current = shown && shown.stamp === now ? shown : null;
  const diff = current && "diff" in current ? current.diff : null;
  const facts = [
    KIND_LABEL[file.kind],
    file.from ? `原本是 ${file.from}` : null,
    diff?.beforeSize != null && diff.afterSize != null && diff.kind === "binary"
      ? `${formatSize(diff.beforeSize)} → ${formatSize(diff.afterSize)}`
      : file.kind !== "deleted"
      ? formatSize(file.size)
      : null,
  ].filter(Boolean);

  let body;
  if (hidden) {
    body = (
      <div className="placeholder">
        <h2>內容先遮住了</h2>
        <p>這個檔案的名稱看起來可能有敏感資料（金鑰、密碼）。先遮住，免得畫面被截圖時一起帶走。</p>
        <div className="placeholder-actions">
          <button className="primary" onClick={() => setRevealed(true)}>
            顯示內容
          </button>
        </div>
      </div>
    );
  } else if (!current) {
    body = <div className="placeholder" />;
  } else if ("error" in current) {
    body = (
      <div className="placeholder" role="alert">
        <h2>無法顯示差異</h2>
        <p>{current.error}</p>
      </div>
    );
  } else if (current.diff.kind === "none") {
    body = (
      <div className="placeholder">
        <p>這個檔案已經沒有變更，或已經提交了。</p>
      </div>
    );
  } else if (current.diff.kind === "binary") {
    body = (
      <div className="placeholder">
        <h2>已變更</h2>
        <p>這不是文字檔，不顯示內容。</p>
        {(current.diff.beforeSize != null || current.diff.afterSize != null) && (
          <p className="muted">
            {current.diff.beforeSize != null ? `之前 ${formatSize(current.diff.beforeSize)}` : "之前沒有這個檔案"}
            {"　·　"}
            {current.diff.afterSize != null ? `現在 ${formatSize(current.diff.afterSize)}` : "現在已刪除"}
          </p>
        )}
      </div>
    );
  } else if (current.diff.kind === "large") {
    body = (
      <div className="placeholder">
        <h2>差異太長，不在這裡顯示</h2>
        <p>超過 5000 行或 1 MB。請用編輯器或其他工具查看。</p>
        {file.kind !== "deleted" && !watching && (
          <div className="placeholder-actions">
            <button className="primary" onClick={() => void openEntry(block.id, file.full)}>
              用預設程式開啟
            </button>
          </div>
        )}
      </div>
    );
  } else if (current.diff.lines.length === 0) {
    body = (
      <div className="placeholder">
        <p>{file.kind === "untracked" || file.kind === "added" ? "這是一個空的新檔案。" : "內容沒有變更，只改了檔案的屬性。"}</p>
      </div>
    );
  } else {
    body = (
      <table className="diff">
        <tbody>
          {current.diff.lines.map((l, i) =>
            l.kind === "hunk" ? (
              <tr key={i} className="diff-hunk">
                <td colSpan={3}>{l.text}</td>
              </tr>
            ) : (
              <tr key={i} className={`diff-${l.kind}`}>
                <td className="diff-no">{l.old ?? ""}</td>
                <td className="diff-no">{l.new ?? ""}</td>
                <td className="diff-text">
                  <span className="diff-sign">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
                  {l.text}
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    );
  }

  return (
    <div className="preview">
      <header className="preview-header">
        <span className="preview-name" title={file.full}>
          {file.path}
        </span>
        <span className="preview-facts">{facts.join("　·　")}</span>
        {file.kind !== "deleted" && !watching && (
          <button className="ghost" onClick={() => void openEntry(block.id, file.full)}>
            用預設程式開啟
          </button>
        )}
      </header>
      <div className="preview-body">{body}</div>
    </div>
  );
}

/** Giving the chosen files' paths to an agent, with a few words; Enter is the user's to press. */
function SendBar({ block, files, onDone }: { block: Block; files: ChangedFile[]; onDone: () => void }) {
  const config = useStore((s) => s.config);
  const sessions = useSessions((s) => s.sessions);
  const agents = useSessions((s) => s.agents);
  const [chosen, setChosen] = useState(() => lastTarget(block.id));
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);

  const targets = (activeWorkspace(config)?.projects ?? [])
    .flatMap((p) => p.blocks)
    .filter((b) => b.kind === "cli" && sessions[b.id]?.running);
  const target = targets.find((b) => b.id === chosen) ?? targets[0];

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!target || busy) return;
    const setError = useStore.getState().setError;
    const session = useSessions.getState().sessions[target.id];
    if (!session?.running) {
      setError(`「${target.name}」已經結束，沒有送達。`);
      return;
    }
    const line = pathsLine(files, target.cwd, asTyped(words));
    if (line.length > WORDS_MOST) {
      setError("選的檔案太多，一次送不完：請少選幾個再送。");
      return;
    }
    setBusy(true);
    try {
      await api.sessionWrite(session.id, asTyped(line));
      rememberTarget(block.id, target.id);
      setError(null);
      useAnnotate.getState().say(`已送到 ${target.name}`);
      onDone();
    } catch (err) {
      setError(`沒有送達「${target.name}」：${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="send-bar" onSubmit={(e) => void send(e)}>
      <div className="send-bar-line">
        <span>已選 {files.length} 個檔案</span>
        <button type="button" className="ghost" onClick={onDone}>
          取消選取
        </button>
      </div>
      {target ? (
        <>
          <label className="send-bar-line">
            <span>送給</span>
            <select aria-label="送給" value={target.id} onChange={(e) => setChosen(e.target.value)}>
              {targets.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}（{commandLabel(sessions[b.id]?.command ?? "")}
                  {agents[b.id] ? `・${AGENT_LABEL[agents[b.id].state]}` : ""}）
                </option>
              ))}
            </select>
          </label>
          <input
            aria-label="要說的話"
            value={words}
            maxLength={WORDS_MOST}
            spellCheck={false}
            placeholder="要說的話（可不填），例如：這幾個不要提交，加進忽略清單"
            onChange={(e) => setWords(e.target.value)}
          />
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "送出中…" : "送到輸入列"}
          </button>
          <span className="muted send-bar-hint">只送路徑，不替你按 Enter。</span>
        </>
      ) : (
        <span className="notice">這個 workspace 沒有執行中的 CLI 區塊：先啟動 agent，再回來送。</span>
      )}
    </form>
  );
}

function ProblemView({ block, listed }: { block: Block; listed: Listed }) {
  const openBlockDialog = useStore((s) => s.openBlockDialog);
  const watching = useContext(Watching);
  const titles: Record<string, string> = {
    "no-git": "找不到 Git",
    "not-repo": "不在 Git 版本庫裡",
    unsafe: "Git 不信任這個版本庫",
    missing: "找不到資料夾",
    timeout: "Git 沒有回應",
    error: "無法列出變更",
  };
  return (
    <div className="placeholder" role="alert">
      <h2>{titles[listed.state] ?? "無法列出變更"}</h2>
      <p>{listed.message}</p>
      <p className="muted">{block.cwd}</p>
      <div className="placeholder-actions">
        <button className="primary" onClick={() => useChanges.getState().look([block.id])}>
          重試
        </button>
        {!watching && <button onClick={() => openBlockDialog({ block })}>修改設定</button>}
      </div>
    </div>
  );
}

export function ChangesView({ block }: { block: Block }) {
  const listed = useChanges((s) => s.lists[block.id]);
  const seen = useChanges((s) => s.seen[block.id]) ?? null;
  const seenAt = useChanges((s) => s.seenAt[block.id]) ?? null;
  /** Just pressed: what was kept is pointed out for a moment. */
  const [kept, setKept] = useState(false);
  const watching = useContext(Watching);
  const openBlockDialog = useStore((s) => s.openBlockDialog);
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);

  useEffect(() => {
    void useChanges.getState().loadSeen(block.id);
  }, [block.id]);

  const ok = listed?.state === "ok" && listed.folder === block.cwd;
  const files = useMemo(() => (ok ? listed.files : []), [ok, listed]);
  const groups = useMemo(() => grouped(files), [files]);
  const chosen = files.find((f) => f.path === chosenPath) ?? null;
  const pickedFiles = files.filter((f) => picked.has(f.path));
  const newCount = files.filter((f) => isNew(f, seen)).length;

  // Files that have left the list are no longer chosen.
  useEffect(() => {
    setPicked((p) => {
      const left = [...p].filter((path) => files.some((f) => f.path === path));
      return left.length === p.size ? p : new Set(left);
    });
  }, [files]);

  const pick = (path: string, on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });

  const fileMenu = (e: MouseEvent, file: ChangedFile) => {
    setChosenPath(file.path);
    const there = file.kind !== "deleted";
    setMenu(
      menuAt(e, [
        ...(there && !watching ? [{ label: "用預設程式開啟", onSelect: () => void openEntry(block.id, file.full) }] : []),
        ...(there ? [{ label: "在檔案總管顯示", onSelect: () => void revealEntry(block.id, file.full) }] : []),
        { label: "複製路徑", onSelect: () => void copyPath(file.full) },
      ]),
    );
  };

  let body;
  if (!listed || listed.folder !== block.cwd) {
    body = (
      <div className="placeholder">
        <p className="muted">正在讀取變更…</p>
      </div>
    );
  } else if (!ok) {
    body = <ProblemView block={block} listed={listed} />;
  } else if (files.length === 0) {
    body = (
      <div className="placeholder">
        <h2>目前是乾淨的</h2>
        <p>和上次提交相比，這個資料夾沒有任何變更。</p>
      </div>
    );
  } else {
    body = (
      <div className="directory">
        <div className="change-side">
          {listed.total > files.length && (
            <p className="change-warning" role="status">
              共 {listed.total} 個檔案，只列出前 {files.length} 個。可能有不該追蹤的資料夾（例如 node_modules、建置產物）沒被忽略，檢查一下 .gitignore。
            </p>
          )}
          <div className="change-list" role="listbox" aria-label={`${block.name} 的變更`}>
            {groups.map((g) => (
              <section key={g.group} className="change-group" data-group={g.group}>
                <h3>
                  {g.label}
                  <span className="muted">{g.files.length}</span>
                </h3>
                {g.files.map((f) => (
                  <Row
                    key={f.path}
                    file={f}
                    seen={seen}
                    chosen={f.path === chosenPath}
                    picked={picked.has(f.path)}
                    watching={watching}
                    onChoose={() => setChosenPath(f.path)}
                    onPick={(on) => pick(f.path, on)}
                    onMenu={(e) => fileMenu(e, f)}
                  />
                ))}
              </section>
            ))}
          </div>
          {!watching && pickedFiles.length > 0 && <SendBar block={block} files={pickedFiles} onDone={() => setPicked(new Set())} />}
        </div>
        {chosenPath !== null && !chosen ? (
          <div className="preview">
            <div className="placeholder">
              <p>這個檔案已經沒有變更，或已經提交了。</p>
            </div>
          </div>
        ) : (
          <DiffPane block={block} file={chosen} />
        )}
      </div>
    );
  }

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
        {ok && listed.total > 0 && (
          <span className="status-chip" title={seen ? `從上次「都看過了」之後，有 ${newCount} 個是新的` : undefined}>
            {listed.total} 個檔案{seen && newCount > 0 ? `・${newCount} 個新的` : ""}
          </span>
        )}
        {!watching && ok && files.length > 0 && (
          <button
            className="ghost"
            title="記下現在的樣子；之後才出現或又被改的檔案會標成「新的」"
            onClick={() => {
              void useChanges.getState().seeAll(block.id);
              setKept(true);
              window.setTimeout(() => setKept(false), 1600);
            }}
          >
            都看過了
          </button>
        )}
        {ok && seenAt !== null && (
          <span
            className={`seen-at${kept ? " is-fresh" : ""}`}
            role="status"
            title={`${new Date(seenAt).toLocaleString("zh-TW", { hour12: false })} 按了「都看過了」；之後才出現或又被改的檔案標成「新的」`}
          >
            已記下 {seenAtLabel(seenAt)}
          </span>
        )}
        <button className="ghost" onClick={() => useChanges.getState().look([block.id])}>
          重新整理
        </button>
        {!watching && (
          <button className="ghost" onClick={() => openBlockDialog({ block })}>
            設定
          </button>
        )}
      </header>
      {body}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </section>
  );
}
