/**
 * How much the agents have used, as Claude Code tells the program that writes
 * its status line: each conversation's window, and the account's allowances.
 * Flurry asks nobody else and reads no file for it, so what is known is only
 * as fresh as the last word from a running agent.
 */
import type { AgentUsage, UsageLimit } from "./api";

/** The account's allowances as last heard, and when that was. */
export interface Limits {
  fiveHour: UsageLimit | null;
  sevenDay: UsageLimit | null;
  /** When any of it was last heard (milliseconds). */
  at: number;
}

export const NO_LIMITS: Limits = { fiveHour: null, sevenDay: null, at: 0 };

/**
 * What is known after another word from an agent. A window it does not
 * mention is kept as it was: agents say nothing of the allowances until they
 * have been answered once, and that is not news of them.
 */
export function heard(before: Limits, usage: AgentUsage, now: number): Limits {
  if (!usage.fiveHour && !usage.sevenDay) return before;
  return { fiveHour: usage.fiveHour ?? before.fiveHour, sevenDay: usage.sevenDay ?? before.sevenDay, at: now };
}

/** An allowance as it stands now: nothing once the time it starts afresh has passed. */
export function standing(limit: UsageLimit | null, now: number): UsageLimit | null {
  if (!limit) return null;
  if (limit.resetsAt !== null && limit.resetsAt * 1000 <= now) return null;
  return limit;
}

/** How far a figure is from being a worry. */
export function level(percent: number): "ok" | "warn" | "danger" {
  return percent >= 90 ? "danger" : percent >= 75 ? "warn" : "ok";
}

/** "2 小時 5 分後重置", for a time in seconds since 1970; empty when it is not known or has passed. */
export function resetsIn(resetsAt: number | null, now: number): string {
  if (resetsAt === null) return "";
  const minutes = Math.ceil((resetsAt * 1000 - now) / 60000);
  if (minutes <= 0) return "";
  if (minutes < 60) return `${minutes} 分後重置`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} 小時 ${minutes % 60} 分後重置` : `${hours} 小時後重置`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} 天 ${hours % 24} 小時後重置` : `${days} 天後重置`;
}

/** How long ago something was heard, for saying how fresh a figure is. */
export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return "剛剛更新";
  if (minutes < 60) return `${minutes} 分鐘前更新`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} 小時前更新` : `${Math.floor(hours / 24)} 天前更新`;
}

/** A count of tokens, short: 950, 95.2k, 1.2M. */
export function tokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${(count / 1000).toFixed(count < 100_000 ? 1 : 0)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/** What is said of one conversation when the pointer rests on its figure. */
export function conversationDetail(usage: AgentUsage): string {
  const lines: string[] = [];
  if (usage.model) lines.push(`模型：${usage.model}`);
  if (usage.contextTokens !== null && usage.contextSize !== null) lines.push(`上下文：${tokens(usage.contextTokens)} / ${tokens(usage.contextSize)} tokens`);
  if (usage.contextPercent !== null) lines.push(`已使用 ${Math.round(usage.contextPercent)}%，滿了會自動壓縮`);
  if (usage.costUsd !== null) lines.push(`這場對話依定價估計：US$${usage.costUsd.toFixed(2)}（訂閱方案不另外收這筆）`);
  return lines.join("\n");
}
