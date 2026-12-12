import { useEffect, useRef, useState } from "react";
import type { Block } from "../lib/api";
import { commandLabel } from "../lib/presets";
import { focusTerminal, mountTerminal } from "../lib/terminals";
import { restartBlock, stopBlock } from "../state/actions";
import { useSessions } from "../state/sessions";
import { useStore } from "../state/store";
import { DirectoryView } from "./DirectoryView";
import { KindIcon } from "./icons";
import { WhiteboardStill } from "./WhiteboardStill";
import { WhiteboardView } from "./WhiteboardView";
import { WindowsView } from "./WindowsView";

function TerminalView({ blockId }: { blockId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    return mountTerminal(blockId, ref.current);
  }, [blockId]);
  return <div className="terminal-view" ref={ref} onMouseDown={() => focusTerminal(blockId)} />;
}

/** `still`: shown where a drawing cannot be worked on, so a whiteboard is a picture of its file. */
/**
 * How the last conversation is gone on with, written out as the agent itself
 * says it when it ends: to be read, or copied and run anywhere.
 */
function ResumeLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(command).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => {},
    );
  return (
    <div className="resume-line">
      <span className="muted">接續上次對話的指令：</span>
      <div>
        <code>{command}</code>
        <button className="ghost" onClick={copy}>
          {copied ? "已複製" : "複製"}
        </button>
      </div>
    </div>
  );
}

export function BlockView({ block, still = false }: { block: Block; still?: boolean }) {
  if (block.kind === "directory") return <DirectoryView block={block} />;
  if (block.kind === "whiteboard") return still ? <WhiteboardStill block={block} /> : <WhiteboardView block={block} />;
  if (block.kind === "windows") return <WindowsView block={block} />;
  if (block.kind !== "cli") {
    return (
      <section className="block-view">
        <header className="block-header">
          <span className="block-icon">
            <KindIcon kind={block.kind} />
          </span>
          <h1>{block.name}</h1>
        </header>
        <div className="placeholder">
          <p>這個類型的工作區塊之後才會提供。</p>
        </div>
      </section>
    );
  }
  return <CliView block={block} />;
}

function CliView({ block }: { block: Block }) {
  const session = useSessions((s) => s.sessions[block.id]);
  const error = useSessions((s) => s.errors[block.id]);
  const busy = useSessions((s) => Boolean(s.busy[block.id]));
  const openBlockDialog = useStore((s) => s.openBlockDialog);
  const sessions = useSessions.getState();

  const running = Boolean(session?.running);
  /** The running program was started from settings that have since changed. */
  const stale = running && session !== undefined && (session.cwd !== block.cwd || session.command !== block.command);
  /** Nothing has been started here since Flurry opened: that is for the user to ask. */
  const waiting = !session && !error && !busy;
  const status = error ? "無法啟動" : running ? "執行中" : session ? "已結束" : busy ? "啟動中…" : "尚未啟動";

  return (
    <section className="block-view">
      <header className="block-header">
        <span className="block-icon">
          <KindIcon kind={block.kind} />
        </span>
        <h1>{block.name}</h1>
        <span className="block-meta" title={`${block.cwd}\n${commandLabel(block.command)}`}>
          <span className="meta-command">{commandLabel(block.command)}</span>
          <span className="meta-cwd">{block.cwd}</span>
        </span>
        <span className={`status-chip${running ? " is-running" : ""}${error ? " is-error" : ""}`}>{status}</span>
        {running && (
          <button className="ghost" disabled={busy} onClick={() => void stopBlock(block)}>
            結束
          </button>
        )}
        <button className="ghost" disabled={busy} onClick={() => void restartBlock(block)}>
          {running ? "重新啟動" : "啟動"}
        </button>
        <button className="ghost" onClick={() => openBlockDialog({ block })}>
          設定
        </button>
      </header>
      {stale && (
        <div className="banner" role="status">
          <span>啟動目錄或啟動指令已變更，重新啟動後才會生效。</span>
          <button disabled={busy} onClick={() => void restartBlock(block)}>
            重新啟動
          </button>
        </div>
      )}
      {session && !session.running && !error && (
        <div className="banner" role="status">
          <span>程式已結束{session.exitCode != null ? `（代碼 ${session.exitCode}）` : ""}。</span>
          {block.resume && (
            <button className="primary" disabled={busy} title={block.resume} onClick={() => void sessions.restart(block.id, true)}>
              接續上次對話
            </button>
          )}
          <button className={block.resume ? "" : "primary"} disabled={busy} onClick={() => void sessions.restart(block.id)}>
            重新啟動
          </button>
        </div>
      )}
      {error ? (
        <div className="placeholder" role="alert">
          <h2>無法啟動</h2>
          <p>{error}</p>
          <div className="placeholder-actions">
            <button className="primary" disabled={busy} onClick={() => void sessions.restart(block.id)}>
              重試
            </button>
            <button onClick={() => openBlockDialog({ block })}>修改設定</button>
          </div>
        </div>
      ) : waiting ? (
        <div className="placeholder">
          <h2>尚未啟動</h2>
          <p>
            <span className="meta-command">{commandLabel(block.command)}</span>
          </p>
          <p>{block.cwd}</p>
          <div className="placeholder-actions">
            {block.resume && (
              <button className="primary" autoFocus title={block.resume} onClick={() => void sessions.restart(block.id, true)}>
                接續上次對話
              </button>
            )}
            <button className={block.resume ? "" : "primary"} autoFocus={!block.resume} onClick={() => void sessions.restart(block.id)}>
              啟動
            </button>
            <button onClick={() => openBlockDialog({ block })}>設定</button>
          </div>
          {block.resume && <ResumeLine command={block.resume} />}
        </div>
      ) : (
        <TerminalView key={block.id} blockId={block.id} />
      )}
    </section>
  );
}
