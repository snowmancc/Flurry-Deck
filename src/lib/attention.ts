/**
 * What an agent says about itself (through its hooks), and which blocks are
 * waiting for the user because of it: the inbox that is worked through.
 */

/** permission: waiting to be allowed something. question: asking the user. */
export type AgentState = "working" | "permission" | "question" | "done" | "error";

export interface AgentInfo {
  state: AgentState;
  /** The last thing it said, or what it is waiting for. */
  message: string;
  /** When it came to be in this state. */
  since: number;
  /** A finished or failed turn the user has looked at. */
  seen: boolean;
}

export const AGENT_LABEL: Record<AgentState, string> = {
  working: "工作中",
  permission: "等待授權",
  question: "在問問題",
  done: "完成",
  error: "出錯",
};

/** Stopped until the user does something: these are worth a system notification. */
export function isWaiting(info: AgentInfo | undefined): boolean {
  return info?.state === "permission" || info?.state === "question";
}

/** In the inbox: waiting for the user, or finished or failed without having been looked at. */
export function needsMe(info: AgentInfo | undefined): boolean {
  if (!info) return false;
  if (isWaiting(info)) return true;
  return (info.state === "done" || info.state === "error") && !info.seen;
}

const RANK: Record<AgentState, number> = { permission: 0, question: 0, error: 1, done: 2, working: 3 };

/** The blocks that need the user: those that are stopped first, and of each kind the longest waiting first. */
export function inbox(agents: Record<string, AgentInfo>, blockIds: string[]): string[] {
  return blockIds
    .filter((id) => needsMe(agents[id]))
    .sort((a, b) => RANK[agents[a].state] - RANK[agents[b].state] || agents[a].since - agents[b].since);
}

/**
 * The next block to go to. From a block that is itself in the inbox, the one
 * after it (round again at the end), so that pressing again moves on even when
 * the first is still waiting. Null when nothing needs the user.
 */
export function nextNeeding(agents: Record<string, AgentInfo>, blockIds: string[], current: string | null): string | null {
  const list = inbox(agents, blockIds);
  if (list.length === 0) return null;
  const at = current ? list.indexOf(current) : -1;
  if (at < 0) return list[0];
  return list.length === 1 ? null : list[(at + 1) % list.length];
}

/** One line for a card or a notification. */
export function oneLine(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
