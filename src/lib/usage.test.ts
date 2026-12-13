import { describe, expect, it } from "vitest";
import type { AgentUsage } from "./api";
import { ago, conversationDetail, heard, level, NO_LIMITS, resetsIn, standing, tokens } from "./usage";

const usage = (over: Partial<AgentUsage> = {}): AgentUsage => ({
  blockId: "b",
  sessionId: "s",
  model: "Opus",
  contextPercent: 47.6,
  contextTokens: 95200,
  contextSize: 200000,
  costUsd: 1.25,
  fiveHour: null,
  sevenDay: null,
  ...over,
});

const NOW = 1_800_000_000_000;
const inSeconds = (s: number) => NOW / 1000 + s;

describe("the account's allowances", () => {
  it("are kept as last heard when an agent says nothing of them", () => {
    const known = heard(NO_LIMITS, usage({ fiveHour: { percent: 62, resetsAt: inSeconds(3600) }, sevenDay: { percent: 30, resetsAt: null } }), NOW);
    expect(known).toEqual({ fiveHour: { percent: 62, resetsAt: inSeconds(3600) }, sevenDay: { percent: 30, resetsAt: null }, at: NOW });
    // An agent that has not been answered yet knows nothing of them.
    expect(heard(known, usage(), NOW + 5000)).toBe(known);
    // One window alone is news of that window only.
    const later = heard(known, usage({ fiveHour: { percent: 70, resetsAt: inSeconds(3000) } }), NOW + 9000);
    expect(later.fiveHour?.percent).toBe(70);
    expect(later.sevenDay?.percent).toBe(30);
    expect(later.at).toBe(NOW + 9000);
  });

  it("stand for nothing once the time they start afresh has passed", () => {
    expect(standing({ percent: 62, resetsAt: inSeconds(60) }, NOW)?.percent).toBe(62);
    expect(standing({ percent: 62, resetsAt: inSeconds(-1) }, NOW)).toBeNull();
    expect(standing({ percent: 62, resetsAt: null }, NOW)?.percent).toBe(62);
    expect(standing(null, NOW)).toBeNull();
  });

  it("are a worry from three quarters, and more so near the end", () => {
    expect([0, 74.9, 75, 89.9, 90, 100].map(level)).toEqual(["ok", "ok", "warn", "warn", "danger", "danger"]);
  });
});

describe("times", () => {
  it("say how long until an allowance starts afresh", () => {
    expect(resetsIn(inSeconds(40), NOW)).toBe("1 分後重置");
    expect(resetsIn(inSeconds(59 * 60), NOW)).toBe("59 分後重置");
    expect(resetsIn(inSeconds(2 * 3600), NOW)).toBe("2 小時後重置");
    expect(resetsIn(inSeconds(2 * 3600 + 5 * 60), NOW)).toBe("2 小時 5 分後重置");
    expect(resetsIn(inSeconds(3 * 86400 + 4 * 3600), NOW)).toBe("3 天 4 小時後重置");
    expect(resetsIn(inSeconds(2 * 86400), NOW)).toBe("2 天後重置");
    expect(resetsIn(inSeconds(-5), NOW)).toBe("");
    expect(resetsIn(null, NOW)).toBe("");
  });

  it("say how fresh a figure is", () => {
    expect(ago(NOW - 20_000, NOW)).toBe("剛剛更新");
    expect(ago(NOW - 5 * 60_000, NOW)).toBe("5 分鐘前更新");
    expect(ago(NOW - 3 * 3600_000, NOW)).toBe("3 小時前更新");
    expect(ago(NOW - 50 * 3600_000, NOW)).toBe("2 天前更新");
  });
});

describe("one conversation", () => {
  it("counts tokens shortly", () => {
    expect([950, 95200, 200000, 1_250_000].map(tokens)).toEqual(["950", "95.2k", "200k", "1.3M"]);
  });

  it("says only what is known", () => {
    expect(conversationDetail(usage())).toBe(
      "模型：Opus\n上下文：95.2k / 200k tokens\n已使用 48%，滿了會自動壓縮\n這場對話依定價估計：US$1.25（訂閱方案不另外收這筆）",
    );
    expect(conversationDetail(usage({ model: "", contextTokens: null, contextPercent: null, costUsd: null }))).toBe("");
  });
});
