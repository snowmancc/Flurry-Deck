import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityTracker, IDLE, SETTLE_MS, type Activity } from "./activity";

function setup(visible: string | null = null) {
  const state = { visible };
  const changes: Array<[string, Activity]> = [];
  const tracker = new ActivityTracker({
    isVisible: (id) => id === state.visible,
    onChange: (id, activity) => changes.push([id, activity]),
  });
  return { state, changes, tracker };
}

describe("ActivityTracker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("marks a hidden block once its output has gone quiet", () => {
    const { tracker, changes } = setup("other");
    tracker.output("a");
    expect(tracker.get("a")).toEqual({ working: true, unread: false });
    vi.advanceTimersByTime(SETTLE_MS - 1);
    expect(tracker.get("a").unread).toBe(false);
    vi.advanceTimersByTime(1);
    expect(tracker.get("a")).toEqual({ working: false, unread: true });
    expect(changes).toEqual([
      ["a", { working: true, unread: false }],
      ["a", { working: false, unread: true }],
    ]);
  });

  it("keeps waiting while output keeps coming", () => {
    const { tracker } = setup("other");
    tracker.output("a");
    for (let i = 0; i < 5; i += 1) {
      vi.advanceTimersByTime(SETTLE_MS - 100);
      tracker.output("a");
    }
    expect(tracker.get("a")).toEqual({ working: true, unread: false });
    vi.advanceTimersByTime(SETTLE_MS);
    expect(tracker.get("a")).toEqual({ working: false, unread: true });
  });

  it("does not mark the block on screen", () => {
    const { tracker } = setup("a");
    tracker.output("a");
    expect(tracker.get("a").working).toBe(true);
    tracker.bell("a");
    vi.advanceTimersByTime(SETTLE_MS);
    expect(tracker.get("a")).toEqual(IDLE);
    tracker.exited("a");
    expect(tracker.get("a")).toEqual(IDLE);
  });

  it("does not mark a block that came on screen before going quiet", () => {
    const { tracker, state } = setup("other");
    tracker.output("a");
    state.visible = "a";
    tracker.seen("a");
    vi.advanceTimersByTime(SETTLE_MS);
    expect(tracker.get("a")).toEqual(IDLE);
  });

  it("counts only output that arrived after the block was last looked at", () => {
    const { tracker, state } = setup("other");
    tracker.output("a");
    // Looked at, then left again before it went quiet: the look cleared it.
    state.visible = "a";
    tracker.seen("a");
    state.visible = "other";
    vi.advanceTimersByTime(SETTLE_MS);
    expect(tracker.get("a").unread).toBe(false);
    // New output after leaving counts again.
    tracker.output("a");
    vi.advanceTimersByTime(SETTLE_MS);
    expect(tracker.get("a").unread).toBe(true);
  });

  it("clears the mark when the block is looked at", () => {
    const { tracker, state } = setup("other");
    tracker.output("a");
    vi.advanceTimersByTime(SETTLE_MS);
    expect(tracker.get("a").unread).toBe(true);
    state.visible = "a";
    tracker.seen("a");
    expect(tracker.get("a")).toEqual(IDLE);
  });

  it("marks a hidden block at once when it rings or ends", () => {
    const { tracker } = setup("other");
    tracker.bell("a");
    expect(tracker.get("a")).toEqual({ working: false, unread: true });

    tracker.output("b");
    tracker.exited("b");
    expect(tracker.get("b")).toEqual({ working: false, unread: true });
    // The pending quiet check was cancelled with it.
    vi.advanceTimersByTime(SETTLE_MS * 2);
    expect(tracker.get("b")).toEqual({ working: false, unread: true });
  });

  it("tracks blocks separately and forgets one that is gone", () => {
    const { tracker, changes } = setup("a");
    tracker.output("a");
    tracker.output("b");
    tracker.forget("b");
    vi.advanceTimersByTime(SETTLE_MS);
    expect(tracker.get("a")).toEqual(IDLE);
    expect(tracker.get("b")).toEqual(IDLE);
    // Nothing is reported for the forgotten block after it went.
    expect(changes.filter(([id]) => id === "b")).toEqual([["b", { working: true, unread: false }]]);
  });

  it("reports only real changes", () => {
    const { tracker, changes } = setup("other");
    tracker.output("a");
    tracker.output("a");
    tracker.output("a");
    tracker.seen("a");
    expect(changes).toHaveLength(1);
  });
});
