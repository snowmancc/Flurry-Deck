import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AnnotateView } from "./components/AnnotateView";
import { BlockView } from "./components/BlockView";
import { Dialogs } from "./components/Dialogs";
import { Sidebar } from "./components/Sidebar";
import type { AgentEvent, AgentUsage, DirChanges, Listed } from "./lib/api";
import { useAnnotate } from "./lib/annotate";
import { inbox, isWaiting } from "./lib/attention";
import { flushBoards } from "./lib/board";
import { useFocus } from "./lib/focus";
import { terminalText } from "./lib/terminals";
import { createProject, createWorkspace, goBack, goToNext } from "./state/actions";
import { useChanges } from "./state/changes";
import { useDirs } from "./state/dirs";
import { usePrompts } from "./state/prompts";
import { useSessions } from "./state/sessions";
import { activeBlock, activeWorkspace, allBlocks, shownBlockIds, useStore } from "./state/store";

function Welcome() {
  const config = useStore((s) => s.config);
  const openBlockDialog = useStore((s) => s.openBlockDialog);
  const ws = activeWorkspace(config);

  if (!ws) {
    return (
      <div className="placeholder">
        <h2>歡迎使用 FlurryDeck</h2>
        <p className="muted">一群 agent 的忙亂，收在同一座指揮台</p>
        <p>先建立一個 workspace，再在裡面用專案區塊整理你的工作區塊。</p>
        <div className="placeholder-actions">
          <button className="primary" onClick={() => void createWorkspace()}>
            建立 workspace
          </button>
        </div>
      </div>
    );
  }
  if (ws.projects.length === 0) {
    return (
      <div className="placeholder">
        <h2>{ws.name}</h2>
        <p>這個 workspace 還沒有專案區塊。專案區塊用來把相關的工作區塊分成一組。</p>
        <div className="placeholder-actions">
          <button className="primary" onClick={() => void createProject(ws.id)}>
            新增專案區塊
          </button>
        </div>
      </div>
    );
  }
  const hasBlocks = ws.projects.some((p) => p.blocks.length > 0);
  return (
    <div className="placeholder">
      <h2>{ws.name}</h2>
      <p>{hasBlocks ? "從左側選一個工作區塊。" : "在專案區塊裡新增第一個工作區塊。"}</p>
      {!hasBlocks && (
        <div className="placeholder-actions">
          <button className="primary" onClick={() => openBlockDialog({ projectId: ws.projects[0].id })}>
            新增工作區塊
          </button>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const loaded = useStore((s) => s.loaded);
  const config = useStore((s) => s.config);
  const error = useStore((s) => s.error);
  const notice = useStore((s) => s.notice);
  const block = activeBlock(config);
  const focused = useFocus((s) => s.on);
  const annotating = useAnnotate((s) => s.open);
  const said = useAnnotate((s) => s.said);
  const agents = useSessions((s) => s.agents);
  /** With the list put away, what needs the user is said in a corner instead. */
  const needing = focused ? inbox(agents, allBlocks(config).map((b) => b.id)) : [];

  useEffect(() => {
    void useStore.getState().load();
    void useSessions.getState().restore();
    void usePrompts.getState().load();
    const offExit = listen<{ id: string; code: number | null }>("session-exit", (e) =>
      useSessions.getState().sessionExited(e.payload.id, e.payload.code),
    );
    const offAgent = listen<AgentEvent>("agent-event", (e) => useSessions.getState().agentEvent(e.payload));
    const offUsage = listen<AgentUsage>("agent-usage", (e) => useSessions.getState().agentUsage(e.payload));
    // Ctrl+Shift+A, wherever the keyboard is: on to the next block that needs the user.
    const onKey = (e: KeyboardEvent) => {
      // F11, wherever the keyboard is: into focus mode and out of it.
      if (e.key === "F11" && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) void useFocus.getState().toggle();
        return;
      }
      // Ctrl+Shift+S, wherever the keyboard is: mark the screenshot on the clipboard for an agent.
      if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) useAnnotate.getState().show();
        return;
      }
      // Ctrl+Shift+B, wherever the keyboard is: back to where the user was before going to one.
      if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) void goBack();
        return;
      }
      if (!e.ctrlKey || !e.shiftKey || e.altKey || e.key.toLowerCase() !== "a") return;
      e.preventDefault();
      e.stopPropagation();
      void goToNext();
    };
    window.addEventListener("keydown", onKey, true);
    // Coming back to Flurry is looking at the block that is shown.
    const onFocus = () => {
      const shown = activeBlock(useStore.getState().config);
      if (shown) useSessions.getState().attend(shown.id);
      // A system prompt may have been changed with another program.
      void usePrompts.getState().load();
      // What a commit or another program did meanwhile, in case the watching missed it.
      useChanges.getState().look(shownBlockIds(useStore.getState().config));
    };
    window.addEventListener("focus", onFocus);
    // Other programs changed files in the folder of the directory block on screen.
    const offDir = listen<DirChanges>("dir-changed", (e) => void useDirs.getState().changed(e.payload));
    // The list of a changes block, on screen or not, changed.
    const offChanges = listen<Listed>("changes-listed", (e) => useChanges.getState().listed(e.payload));
    // Closing the window ends every program: ask first when any is running.
    const offClose = getCurrentWindow().onCloseRequested(async (e) => {
      const sessions = useSessions.getState().sessions;
      // Named with their workspace: the one still running may be out of sight.
      const names = useStore
        .getState()
        .config.workspaces.flatMap((w) =>
          w.projects.flatMap((p) => p.blocks.filter((b) => sessions[b.id]?.running).map((b) => `・${w.name} › ${b.name}`)),
        );
      const count = names.length;
      // A drawing changed a moment ago is written before the window goes.
      if (count === 0) return flushBoards();
      e.preventDefault();
      const ok = await useStore.getState().confirm({
        title: "關閉 Flurry",
        message: `有 ${count} 個程式還在執行，關閉後都會被結束：\n${names.join("\n")}`,
        okLabel: "結束並關閉",
        danger: true,
      });
      if (!ok) return;
      await flushBoards();
      await getCurrentWindow().destroy();
    });
    // For the end-to-end tests: what a block's terminal shows.
    (window as unknown as { __flurryTerminalText?: typeof terminalText }).__flurryTerminalText = terminalText;
    return () => {
      void offExit.then((off) => off());
      void offAgent.then((off) => off());
      void offUsage.then((off) => off());
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("focus", onFocus);
      void offDir.then((off) => off());
      void offChanges.then((off) => off());
      void offClose.then((off) => off());
    };
  }, []);

  // Every changes block is kept up to date, on screen or not.
  useEffect(() => {
    if (loaded) useChanges.getState().sync(config);
  }, [config, loaded]);

  // A block that is on screen has no news.
  const shown = shownBlockIds(config).join("|");
  useEffect(() => {
    for (const id of shown.split("|")) if (id) useSessions.getState().seen(id);
  }, [shown]);

  // The block shown by itself has the user's attention.
  const alone = activeBlock(config)?.id;
  useEffect(() => {
    if (alone && document.hasFocus()) useSessions.getState().attend(alone);
  }, [alone]);

  // A deleted block takes its terminal view with it.
  const blockIds = allBlocks(config)
    .map((b) => b.id)
    .join("|");
  useEffect(() => {
    if (!loaded) return;
    const alive = new Set(blockIds.split("|"));
    const known = useSessions.getState();
    const seen = new Set([...Object.keys(known.sessions), ...Object.keys(known.errors), ...Object.keys(known.activity)]);
    for (const id of seen) if (!alive.has(id)) known.forget(id);
    for (const id of Object.keys(useDirs.getState().dirs)) if (!alive.has(id)) useDirs.getState().forget(id);
  }, [blockIds, loaded]);

  if (!loaded) return null;

  return (
    <div className="app">
      <Sidebar />
      <main className="main">
        {notice && (
          <div className="banner is-warning" role="status">
            <span>{notice}</span>
            <button onClick={() => useStore.getState().setNotice(null)}>知道了</button>
          </div>
        )}
        {block ? <BlockView key={block.id} block={block} /> : <Welcome />}
      </main>
      {focused && (
        <div className="focus-edge">
          <button className="focus-exit" onClick={() => void useFocus.getState().set(false)}>
            離開專心模式（F11）
          </button>
        </div>
      )}
      {needing.length > 0 && (
        <button
          className={`focus-inbox${needing.some((id) => isWaiting(agents[id])) ? " is-waiting" : ""}`}
          title="到下一個需要你的區塊（Ctrl+Shift+A）"
          onClick={() => void goToNext()}
        >
          <span className="inbox-count">{needing.length}</span>
          <span>個區塊需要你</span>
        </button>
      )}
      {error && (
        <div className="toast" role="alert">
          <span>{error}</span>
          <button className="ghost" aria-label="關閉訊息" onClick={() => useStore.getState().setError(null)}>
            ✕
          </button>
        </div>
      )}
      {annotating && <AnnotateView />}
      {said && (
        <div className="annotate-said" role="status">
          {said}
        </div>
      )}
      <Dialogs />
    </div>
  );
}
