import { describe, expect, it } from "vitest";
import type { Block, Pane } from "./api";
import { zoomAt, zoomStep, addPane, candidates, livePanes, MIN_H, MIN_W, movePane, panTo, raise, removePane, resizePane } from "./panes";

const block = (id: string, kind = "cli"): Block => ({
  id,
  name: id,
  layout: "",
  cells: [],
  ratios: [],
  kind,
  resume: "",
  prompt: "",
  promptHeld: "",
  cwd: "",
  command: "",
  file: "",
  panes: [],
  panX: 0,
  zoom: 0,
  panY: 0,
});
const pane = (blockId: string, x = 0, y = 0, w = 400, h = 300): Pane => ({ blockId, x, y, w, h });
const ids = (panes: Pane[]) => panes.map((p) => p.blockId).join(",");

describe("windows", () => {
  const blocks = [block("a"), block("b"), block("c", "directory"), block("w", "windows")];

  it("shows only blocks that are still there, and never a windows block", () => {
    expect(ids(livePanes([pane("a"), pane("gone"), pane("w"), pane("c")], blocks))).toBe("a,c");
  });

  it("offers the blocks that have no window yet", () => {
    expect(candidates([pane("a")], blocks).map((b) => b.id)).toEqual(["b", "c"]);
  });

  it("puts a new window in view and in front, not exactly over another", () => {
    const first = addPane({ panes: [], panX: -100, panY: 50, zoom: 100 }, "a");
    expect(first).toEqual([{ blockId: "a", x: 132, y: -18, w: 640, h: 420 }]);
    const second = addPane({ panes: first, panX: -100, panY: 50, zoom: 100 }, "b");
    expect(ids(second)).toBe("a,b");
    expect([second[1].x, second[1].y]).toEqual([160, 10]);
    expect(addPane({ panes: [], panX: 0, panY: 0, zoom: 100 }, "a", { x: 10.4, y: 20.6 })[0]).toMatchObject({ x: 10, y: 21 });
  });

  it("only brings a block's window forward when it already has one", () => {
    expect(ids(addPane({ panes: [pane("a"), pane("b")], panX: 0, panY: 0, zoom: 100 }, "a"))).toBe("b,a");
  });

  it("raises and removes", () => {
    const panes = [pane("a"), pane("b"), pane("c")];
    expect(ids(raise(panes, "a"))).toBe("b,c,a");
    expect(raise(panes, "c")).toBe(panes);
    expect(raise(panes, "nope")).toBe(panes);
    expect(ids(removePane(panes, "b"))).toBe("a,c");
  });

  it("moves", () => {
    expect(movePane(pane("a", 10, 10), -30.4, 5)).toMatchObject({ x: -20, y: 15, w: 400, h: 300 });
  });

  it("sizes from any edge, keeping the opposite edge in place", () => {
    const p = pane("a", 100, 100, 400, 300);
    expect(resizePane(p, "e", 50, 999)).toMatchObject({ x: 100, y: 100, w: 450, h: 300 });
    expect(resizePane(p, "se", 50, -20)).toMatchObject({ w: 450, h: 280 });
    expect(resizePane(p, "w", 50, 0)).toMatchObject({ x: 150, w: 350 });
    expect(resizePane(p, "nw", -20, -10)).toMatchObject({ x: 80, y: 90, w: 420, h: 310 });
  });

  it("never sizes below the least, and does not push the window along", () => {
    const p = pane("a", 100, 100, 400, 300);
    expect(resizePane(p, "se", -9999, -9999)).toMatchObject({ x: 100, y: 100, w: MIN_W, h: MIN_H });
    expect(resizePane(p, "nw", 9999, 9999)).toMatchObject({ x: 500 - MIN_W, y: 400 - MIN_H, w: MIN_W, h: MIN_H });
  });

  it("brings a window into view", () => {
    expect(panTo(pane("a", 900, -300))).toEqual({ panX: -868, panY: 332 });
  });

  it("is shown larger or smaller about a point that stays put", () => {
    const start = { panes: [], panX: 100, panY: 40, zoom: 100 };
    const half = zoomAt(start, 50, 300, 200);
    expect(half).toMatchObject({ zoom: 50, panX: 200, panY: 120 });
    // The spot of the surface under (300, 200) is the same before and after.
    expect((300 - start.panX) / 1).toBe((300 - half.panX) / 0.5);
    expect(zoomAt(start, 1, 0, 0).zoom).toBe(20);
    expect(zoomAt(start, 900, 0, 0).zoom).toBe(150);
    expect(zoomAt(half, 100, 300, 200)).toMatchObject({ panX: 100, panY: 40 });
  });

  it("steps through sizes and stops at the ends", () => {
    expect(zoomStep(100, -1)).toBe(75);
    expect(zoomStep(100, 1)).toBe(125);
    expect(zoomStep(60, 1)).toBe(67);
    expect(zoomStep(20, -1)).toBe(20);
    expect(zoomStep(150, 1)).toBe(150);
  });

  it("finds a window and adds one in view at any size", () => {
    expect(panTo(pane("a", 900, -300), 50)).toEqual({ panX: -418, panY: 182 });
    expect(addPane({ panes: [], panX: -100, panY: 50, zoom: 50 }, "a")[0]).toMatchObject({ x: 264, y: -36 });
  });
});
