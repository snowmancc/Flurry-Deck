import { create } from "zustand";
import { ActivityTracker, IDLE, type Activity } from "../lib/activity";
import { api, errorMessage, isAppError, type AgentEvent, type AgentUsage, type SessionInfo } from "../lib/api";
import { AGENT_LABEL, isWaiting, oneLine, type AgentInfo } from "../lib/attention";
import { notifyUser } from "../lib/notify";
import { heard, NO_LIMITS, type Limits } from "../lib/usage";
import { findResume } from "../lib/resume";
import { connectTerminal, disposeTerminal, setTerminalEvents, terminalTail } from "../lib/terminals";
import { activeBlock, allBlocks, shownBlockIds, useStore } from "./store";

interface SessionsState {
  /** The session of each block: running, or finished and still shown. */
  sessions: Record<string, SessionInfo>;
  /** Why a block's program could not be started. */
  errors: Record<string, string>;
  /** Blocks not started because their system prompt could not be had, and whether their last conversation was to be gone on with. */
  promptGone: Record<string, { resume: boolean }>;
  /** Blocks with a start or stop in progress. */
  busy: Record<string, boolean>;
  activity: Record<string, Activity>;
  /** What the agent in a block last said about itself; only agents that say so are here. */
  agents: Record<string, AgentInfo>;

  /** Each block's conversation as its agent last told of it. */
  usage: Record<string, AgentUsage>;
  /** The account's allowances as last heard from any agent. */
  limits: Limits;

  /** An agent said something about itself. */
  agentEvent(event: AgentEvent): void;
  /** An agent said how much it has used. */
  agentUsage(usage: AgentUsage): void;
  /** The user gave the block their attention: a finished turn there is no longer news. */
  attend(blockId: string): void;
  /** Pick up sessions that are already running (after the view reloads). */
  restore(): Promise<void>;
  /** Start the block's program; one that is running is ended first. Nothing starts without this. */
  restart(blockId: string, resume?: boolean, withoutPrompt?: boolean): Promise<void>;
  stop(blockId: string): Promise<void>;
  sessionExited(id: string, code: number | null): void;
  /** The block came on screen. */
  seen(blockId: string): void;
  forget(blockId: string): void;
}

/** Callers waiting for a session to end, by session id. */
const exitWaiters = new Map<string, () => void>();

function waitForExit(id: string): Promise<void> {
  return new Promise((resolve) => {
    exitWaiters.set(id, resolve);
    setTimeout(resolve, 5000);
  });
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

export const useSessions = create<SessionsState>((set, get) => {
  const tracker = new ActivityTracker({
    isVisible: (blockId) => shownBlockIds(useStore.getState().config).includes(blockId),
    onChange: (blockId, activity) => set({ activity: { ...get().activity, [blockId]: activity } }),
  });
  setTerminalEvents({
    onOutput: (blockId) => tracker.output(blockId),
    onBell: (blockId) => tracker.bell(blockId),
    // Nothing says when a question was answered or a permission refused: a key pressed there is taken as the answer.
    onKey: (blockId) => {
      const info = get().agents[blockId];
      if (isWaiting(info)) set({ agents: { ...get().agents, [blockId]: { ...info, state: "working", message: "", since: Date.now() } } });
    },
  });

  /** The block is the one shown by itself, in a Flurry that is being looked at. */
  const inFront = (blockId: string) => document.hasFocus() && activeBlock(useStore.getState().config)?.id === blockId;

  const setBusy = (blockId: string, value: boolean) =>
    set({ busy: value ? { ...get().busy, [blockId]: true } : without(get().busy, blockId) });

  const endRunning = async (blockId: string) => {
    const current = get().sessions[blockId];
    if (!current?.running) return;
    const done = waitForExit(current.id);
    await api.sessionKill(current.id).catch(() => {});
    await done;
  };

  /**
   * An agent that ends by itself says how to go on with its conversation:
   * that is kept with the block. One that says nothing keeps what was there.
   */
  const keepResume = async (blockId: string) => {
    // Its last words may still be on their way to the view.
    await new Promise((r) => setTimeout(r, 150));
    const found = findResume(terminalTail(blockId));
    const block = allBlocks(useStore.getState().config).find((b) => b.id === blockId);
    if (!found || !block || block.resume === found) return;
    const config = await api.blockSetResume(blockId, found).catch(() => null);
    if (config) useStore.setState({ config });
  };

  /** The program was started just now, not only shown again after the view was reloaded. */
  const fresh = (blockId: string) => Boolean(get().busy[blockId]);

  /** The block's conversation goes by the system prompt with this mark. */
  const holdPrompt = async (blockId: string, mark: string) => {
    const block = allBlocks(useStore.getState().config).find((b) => b.id === blockId);
    if (!block || block.promptHeld === mark) return;
    const config = await api.blockSetPromptHeld(blockId, mark).catch(() => null);
    if (config) useStore.setState({ config });
  };

  const start = async (blockId: string, resume = false, withoutPrompt = false) => {
    set({ promptGone: without(get().promptGone, blockId) });
    try {
      const info = await connectTerminal(blockId, resume, withoutPrompt);
      // A new conversation goes by what it was started with; one gone on with keeps its own.
      if (fresh(blockId) && !resume) await holdPrompt(blockId, info.promptMark);
      set({
        agents: get().sessions[blockId]?.id === info.id ? get().agents : without(get().agents, blockId),
        sessions: { ...get().sessions, [blockId]: info },
        errors: without(get().errors, blockId),
      });
    } catch (e) {
      set({ errors: { ...get().errors, [blockId]: errorMessage(e) } });
      if (isAppError(e) && e.kind === "prompt_gone") set({ promptGone: { ...get().promptGone, [blockId]: { resume } } });
    }
  };

  return {
    sessions: {},
    errors: {},
    promptGone: {},
    busy: {},
    activity: {},
    agents: {},
    usage: {},
    limits: NO_LIMITS,

    agentUsage(usage) {
      // The allowances are the account's, whichever program tells of them; the rest is one program's own.
      const limits = heard(get().limits, usage, Date.now());
      const current = get().sessions[usage.blockId]?.id === usage.sessionId;
      set({ limits, usage: current ? { ...get().usage, [usage.blockId]: usage } : get().usage });
    },

    agentEvent(event) {
      const { blockId } = event;
      const block = allBlocks(useStore.getState().config).find((b) => b.id === blockId);
      // Word from a program that has since been replaced says nothing of the one running now.
      if (!block || get().sessions[blockId]?.id !== event.sessionId) return;
      if (event.resume && event.resume !== block.resume) {
        void api
          .blockSetResume(blockId, event.resume)
          .then((config) => useStore.setState({ config }))
          .catch(() => {});
      }
      if (event.renewed) void holdPrompt(blockId, get().sessions[blockId].promptMark);
      const before = get().agents[blockId];
      if (event.state === "idle") {
        set({ agents: without(get().agents, blockId) });
        return;
      }
      if (before?.state === event.state && event.state === "working") return;
      const next: AgentInfo = { state: event.state, message: event.message, since: Date.now(), seen: inFront(blockId) };
      set({ agents: { ...get().agents, [blockId]: next } });
      // The system speaks up only for an agent that has stopped to wait, and only when that is not already in view.
      const inView = document.hasFocus() && shownBlockIds(useStore.getState().config).includes(blockId);
      if (isWaiting(next) && !isWaiting(before) && !inView) {
        void notifyUser(`${block.name}：${AGENT_LABEL[next.state]}`, oneLine(next.message));
      }
    },

    attend(blockId) {
      const info = get().agents[blockId];
      if (!info || info.seen || (info.state !== "done" && info.state !== "error")) return;
      set({ agents: { ...get().agents, [blockId]: { ...info, seen: true } } });
    },

    async restore() {
      const list = await api.sessionList().catch(() => []);
      for (const info of list) {
        if (!info.running || get().sessions[info.blockId]) continue;
        await start(info.blockId);
      }
    },

    async restart(blockId, resume = false, withoutPrompt = false) {
      if (get().busy[blockId]) return;
      setBusy(blockId, true);
      try {
        await endRunning(blockId);
        await start(blockId, resume, withoutPrompt);
      } finally {
        setBusy(blockId, false);
      }
    },

    async stop(blockId) {
      if (get().busy[blockId]) return;
      setBusy(blockId, true);
      try {
        await endRunning(blockId);
      } finally {
        setBusy(blockId, false);
      }
    },

    sessionExited(id, code) {
      exitWaiters.get(id)?.();
      exitWaiters.delete(id);
      const sessions = { ...get().sessions };
      for (const [blockId, info] of Object.entries(sessions)) {
        if (info.id !== id) continue;
        sessions[blockId] = { ...info, running: false, exitCode: code };
        tracker.exited(blockId);
        if (get().agents[blockId]) set({ agents: without(get().agents, blockId) });
        void keepResume(blockId);
      }
      set({ sessions });
    },

    seen(blockId) {
      tracker.seen(blockId);
    },

    forget(blockId) {
      tracker.forget(blockId);
      set({
        sessions: without(get().sessions, blockId),
        errors: without(get().errors, blockId),
        promptGone: without(get().promptGone, blockId),
        busy: without(get().busy, blockId),
        activity: without(get().activity, blockId),
        agents: without(get().agents, blockId),
        usage: without(get().usage, blockId),
      });
      disposeTerminal(blockId);
    },
  };
});

export function activityOf(activity: Record<string, Activity>, blockId: string): Activity {
  return activity[blockId] ?? IDLE;
}

/** How many programs are running among these blocks. */
export function runningCount(sessions: Record<string, SessionInfo>, blockIds: string[]): number {
  return blockIds.filter((id) => sessions[id]?.running).length;
}
