import { useContext, useEffect, useRef, useState } from "react";
import type { Block } from "../lib/api";
import { commandLabel } from "../lib/presets";
import { goesOn, promptNews } from "../lib/prompts";
import { focusTerminal, mountTerminal } from "../lib/terminals";
import { conversationDetail, level } from "../lib/usage";
import { Watching } from "../lib/watching";
import { restartBlock, stopBlock } from "../state/actions";
import { currentMark, usePrompts } from "../state/prompts";
import { useSessions } from "../state/sessions";
import { useStore } from "../state/store";
import { ChangesView } from "./ChangesView";
import { DirectoryView } from "./DirectoryView";
import { KindIcon } from "./icons";
import { WhiteboardStill } from "./WhiteboardStill";
import { WhiteboardView } from "./WhiteboardView";
import { SplitView } from "./SplitView";
import { WindowsView } from "./WindowsView";

function TerminalView({ blockId }: { blockId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const watching = useContext(Watching);
  useEffect(() => {
    if (!ref.current) return;
    return mountTerminal(blockId, ref.current, watching);
  }, [blockId, watching]);
  return <div className={`terminal-view${watching ? " is-watched" : ""}`} ref={ref} onMouseDown={() => !watching && focusTerminal(blockId)} />;
}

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

export function BlockView({ block }: { block: Block }) {
  /** Where a block is only watched, a whiteboard is a picture of its file. */
  const watching = useContext(Watching);
  if (block.kind === "directory") return <DirectoryView block={block} />;
  if (block.kind === "changes") return <ChangesView block={block} />;
  if (block.kind === "whiteboard") return watching ? <WhiteboardStill block={block} /> : <WhiteboardView block={block} />;
  if (block.kind === "windows") return <WindowsView block={block} />;
  if (block.kind === "split") return <SplitView block={block} />;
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
  const promptGone = useSessions((s) => s.promptGone[block.id]);
  const prompts = usePrompts((s) => s.list);
  const openBlockDialog = useStore((s) => s.openBlockDialog);
  const sessions = useSessions.getState();
  /** Watched, not worked in: it is started, ended and set up from its own view. */
  const watching = useContext(Watching);

  const running = Boolean(session?.running);
  /** What the program running now last said of its conversation. */
  const told = useSessions((s) => s.usage[block.id]);
  const used = running && told?.sessionId === session?.id ? told : undefined;
  /** The running program was started from settings that have since changed. */
  const stale = running && session !== undefined && (session.cwd !== block.cwd || session.command !== block.command);
  const promptNow = currentMark(prompts, block);
  const promptMissing = prompts !== null && promptNow === null;
  /** The running conversation does not go by the block's system prompt as it is now. */
  const news = running && session ? promptNews(promptNow, session.promptMark, block.promptHeld) : null;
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
        {block.prompt && (
          <span
            className={`prompt-chip${promptMissing ? " is-gone" : ""}`}
            title={
              promptMissing
                ? "這份系統提示詞找不到或無法使用，下次啟動時要重新選"
                : `系統提示詞，每次啟動都帶著：\n\n${prompts?.find((p) => p.name === block.prompt)?.text ?? ""}`
            }
          >
            {block.prompt}
          </span>
        )}
        {used && used.contextPercent !== null && (
          <span className={`usage-chip is-${level(used.contextPercent)}`} title={conversationDetail(used)}>
            上下文 {Math.round(used.contextPercent)}%
          </span>
        )}
        <span className={`status-chip${running ? " is-running" : ""}${error ? " is-error" : ""}`}>{status}</span>
        {running && !watching && (
          <button className="ghost" disabled={busy} onClick={() => void stopBlock(block)}>
            結束
          </button>
        )}
        {!watching && (
          <button className="ghost" disabled={busy} onClick={() => void restartBlock(block)}>
            {running ? "重新啟動" : "啟動"}
          </button>
        )}
        {!watching && (
          <button className="ghost" onClick={() => openBlockDialog({ block })}>
            設定
          </button>
        )}
      </header>
      {stale && !watching && (
        <div className="banner" role="status">
          <span>啟動目錄或啟動指令已變更，重新啟動後才會生效。</span>
          <button disabled={busy} onClick={() => void restartBlock(block)}>
            重新啟動
          </button>
        </div>
      )}
      {news && !stale && !watching && (
        <div className="banner" role="status">
          <span>
            {news === "held"
              ? "這場對話還照著它開始時的系統提示詞；開新對話，或對話壓縮之後，才會換成現在的。"
              : goesOn(block.command)
                ? "系統提示詞已更新，重新啟動並開新對話後生效。"
                : "系統提示詞已更新，開新對話後生效。"}
          </span>
          {!goesOn(block.command) && (
            <button disabled={busy} onClick={() => void restartBlock(block)}>
              開新對話
            </button>
          )}
        </div>
      )}
      {session && !session.running && !error && (
        <div className="banner" role="status">
          <span>程式已結束{session.exitCode != null ? `（代碼 ${session.exitCode}）` : ""}。</span>
          {block.resume && !watching && (
            <button className="primary" disabled={busy} title={block.resume} onClick={() => void sessions.restart(block.id, true)}>
              接續上次對話
            </button>
          )}
          {!watching && (
            <button className={block.resume ? "" : "primary"} disabled={busy} onClick={() => void sessions.restart(block.id)}>
              重新啟動
            </button>
          )}
        </div>
      )}
      {error ? (
        <div className="placeholder" role="alert">
          <h2>無法啟動</h2>
          <p>{error}</p>
          <div className="placeholder-actions" hidden={watching}>
            <button className="primary" disabled={busy} onClick={() => void sessions.restart(block.id, promptGone?.resume)}>
              重試
            </button>
            {promptGone && (
              <button disabled={busy} onClick={() => void sessions.restart(block.id, promptGone.resume, true)}>
                這次不帶提示詞
              </button>
            )}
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
          <div className="placeholder-actions" hidden={watching}>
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
          {block.resume && !watching && <ResumeLine command={block.resume} />}
        </div>
      ) : (
        <TerminalView key={block.id} blockId={block.id} />
      )}
    </section>
  );
}
