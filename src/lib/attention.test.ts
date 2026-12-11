import { describe, expect, it } from "vitest";
import { inbox, isWaiting, needsMe, nextNeeding, oneLine, type AgentInfo, type AgentState } from "./attention";

const info = (state: AgentState, since = 0, seen = false): AgentInfo => ({ state, message: "", since, seen });

describe("attention", () => {
  it("tells waiting for the user from having finished", () => {
    expect(isWaiting(info("permission"))).toBe(true);
    expect(isWaiting(info("question"))).toBe(true);
    expect(isWaiting(info("done"))).toBe(false);
    expect(isWaiting(undefined)).toBe(false);
  });

  it("keeps a finished turn in the inbox only until it is looked at", () => {
    expect(needsMe(info("done"))).toBe(true);
    expect(needsMe(info("done", 0, true))).toBe(false);
    expect(needsMe(info("error", 0, true))).toBe(false);
    expect(needsMe(info("permission", 0, true))).toBe(true);
    expect(needsMe(info("working"))).toBe(false);
  });

  it("puts what is stopped first, then failures, then what is done, oldest first", () => {
    const agents = {
      a: info("done", 1),
      b: info("permission", 9),
      c: info("working", 0),
      d: info("error", 5),
      e: info("question", 3),
      f: info("done", 0, true),
    };
    expect(inbox(agents, ["a", "b", "c", "d", "e", "f", "gone"])).toEqual(["e", "b", "d", "a"]);
  });

  it("goes to the next one, and on from one that still waits", () => {
    const agents = { a: info("permission", 1), b: info("question", 2), c: info("done", 3) };
    const ids = ["a", "b", "c", "x"];
    expect(nextNeeding(agents, ids, null)).toBe("a");
    expect(nextNeeding(agents, ids, "x")).toBe("a");
    expect(nextNeeding(agents, ids, "a")).toBe("b");
    expect(nextNeeding(agents, ids, "c")).toBe("a");
    expect(nextNeeding({ a: info("permission") }, ids, "a")).toBeNull();
    expect(nextNeeding({}, ids, "a")).toBeNull();
  });

  it("makes one line of what was said", () => {
    expect(oneLine("  done.\n\nAll  tests pass. ")).toBe("done. All tests pass.");
    expect(oneLine("x".repeat(200), 10)).toBe("xxxxxxxxx…");
  });
});
