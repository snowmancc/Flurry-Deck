import { describe, expect, it } from "vitest";
import type { Block } from "./api";
import { cellRects, cleanLines, dragLines, LAYOUTS, liveCells, moveLine, placeBlock, refitCells, splitCandidates } from "./split";

const block = (id: string, kind = "cli") => ({ id, kind }) as Block;

describe("cellRects", () => {
  it("fills the area exactly, whatever the layout and its lines", () => {
    for (const layout of LAYOUTS) {
      for (const lines of [layout.lines, [200, 800], [850, 150], []]) {
        const rects = cellRects(layout.id, lines);
        expect(rects).toHaveLength(layout.cells);
        expect(rects.reduce((sum, r) => sum + r.w * r.h, 0)).toBe(1_000_000);
        for (const r of rects) expect(Math.min(r.w, r.h)).toBeGreaterThanOrEqual(150);
      }
    }
  });
  it("puts four cells in reading order", () => {
    expect(cellRects("quad", [400, 600])).toEqual([
      { x: 0, y: 0, w: 400, h: 600 },
      { x: 400, y: 0, w: 600, h: 600 },
      { x: 0, y: 600, w: 400, h: 400 },
      { x: 400, y: 600, w: 600, h: 400 },
    ]);
  });
  it("an unknown layout is the first", () => {
    expect(cellRects("spiral", [])).toEqual(cellRects("halves", []));
  });
});

describe("lines", () => {
  it("are kept from the edges and in order", () => {
    expect(cleanLines("halves", [20])).toEqual([150]);
    expect(cleanLines("thirds", [800, 200])).toEqual([700, 850]);
    expect(cleanLines("quad", [])).toEqual([500, 500]);
  });
  it("stop at their neighbour when moved", () => {
    expect(moveLine("thirds", [333, 667], 0, 900)).toEqual([517, 667]);
    expect(moveLine("thirds", [333, 667], 1, 100)).toEqual([333, 483]);
    expect(moveLine("quad", [500, 500], 1, 990)).toEqual([500, 850]);
  });
  it("run only along the cells they divide", () => {
    expect(dragLines("left-two", [400, 300])).toEqual([
      { index: 0, axis: "x", at: 400, from: 0, to: 1000 },
      { index: 1, axis: "y", at: 300, from: 400, to: 1000 },
    ]);
  });
});

describe("cells", () => {
  const blocks = [block("a"), block("b"), block("w", "windows"), block("s", "split")];
  it("show only blocks that are there and can be shown", () => {
    expect(liveCells("thirds", ["a", "gone", "w"], blocks)).toEqual(["a", "", ""]);
    expect(liveCells("quad", ["a"], blocks)).toEqual(["a", "", "", ""]);
    expect(liveCells("halves", ["a", "b", "a"], blocks)).toEqual(["a", "b"]);
  });
  it("offer the blocks without a cell", () => {
    expect(splitCandidates(["a", ""], blocks).map((b) => b.id)).toEqual(["b"]);
  });
  it("take a new block in place of the old, and swap two that are both shown", () => {
    expect(placeBlock(["a", ""], 1, "b")).toEqual(["a", "b"]);
    expect(placeBlock(["a", "b"], 0, "c")).toEqual(["c", "b"]);
    expect(placeBlock(["a", "b", ""], 0, "b")).toEqual(["b", "a", ""]);
    expect(placeBlock(["a", "b", ""], 2, "a")).toEqual(["", "b", "a"]);
  });
  it("keep as many blocks as fit when the layout changes", () => {
    expect(refitCells(["a", "b"], "quad")).toEqual(["a", "b", "", ""]);
    expect(refitCells(["", "a", "", "b"], "halves")).toEqual(["a", "b"]);
    expect(refitCells(["a", "b", "c"], "rows")).toEqual(["a", "b"]);
  });
});
