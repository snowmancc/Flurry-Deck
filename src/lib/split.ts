/** A split block: the area divided into cells, each showing another block. */
import type { Block } from "./api";

export interface SplitLayout {
  id: string;
  label: string;
  cells: number;
  /** Where its lines start out, in thousandths of the area. */
  lines: number[];
}

/** The same divisions, in the same order, as the backend knows. The first is what a new block has. */
export const LAYOUTS: SplitLayout[] = [
  { id: "halves", label: "左右", cells: 2, lines: [500] },
  { id: "wide-left", label: "左大右小", cells: 2, lines: [667] },
  { id: "thirds", label: "三欄", cells: 3, lines: [333, 667] },
  { id: "left-two", label: "左一右二", cells: 3, lines: [500, 500] },
  { id: "quad", label: "四宮格", cells: 4, lines: [500, 500] },
  { id: "rows", label: "上下", cells: 2, lines: [500] },
];

export function layoutOf(id: string): SplitLayout {
  return LAYOUTS.find((l) => l.id === id) ?? LAYOUTS[0];
}

/** How near an edge a line can be put, and the least two lines of one side keep between them. */
export const LINE_MIN = 150;
export const LINE_MAX = 850;
const LINE_GAP = 150;

/** A part of the area, in thousandths. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A line between cells that can be dragged: which of the layout's lines, and where it lies. */
export interface Line {
  index: number;
  axis: "x" | "y";
  at: number;
  /** The stretch of the other side it runs along. */
  from: number;
  to: number;
}

/** The layout's lines, put right: every one given, away from the edges, in order. */
export function cleanLines(layoutId: string, lines: number[]): number[] {
  const layout = layoutOf(layoutId);
  const clean = layout.lines.map((start, i) => Math.min(LINE_MAX, Math.max(LINE_MIN, Math.round(lines[i] ?? start))));
  if (layout.id === "thirds") {
    clean[0] = Math.min(clean[0], LINE_MAX - LINE_GAP);
    clean[1] = Math.max(clean[1], clean[0] + LINE_GAP);
  }
  return clean;
}

/** Where each cell is, in the layout's order. */
export function cellRects(layoutId: string, lines: number[]): Rect[] {
  const [a, b] = cleanLines(layoutId, lines);
  switch (layoutOf(layoutId).id) {
    case "thirds":
      return [
        { x: 0, y: 0, w: a, h: 1000 },
        { x: a, y: 0, w: b - a, h: 1000 },
        { x: b, y: 0, w: 1000 - b, h: 1000 },
      ];
    case "left-two":
      return [
        { x: 0, y: 0, w: a, h: 1000 },
        { x: a, y: 0, w: 1000 - a, h: b },
        { x: a, y: b, w: 1000 - a, h: 1000 - b },
      ];
    case "quad":
      return [
        { x: 0, y: 0, w: a, h: b },
        { x: a, y: 0, w: 1000 - a, h: b },
        { x: 0, y: b, w: a, h: 1000 - b },
        { x: a, y: b, w: 1000 - a, h: 1000 - b },
      ];
    case "rows":
      return [
        { x: 0, y: 0, w: 1000, h: a },
        { x: 0, y: a, w: 1000, h: 1000 - a },
      ];
    default:
      return [
        { x: 0, y: 0, w: a, h: 1000 },
        { x: a, y: 0, w: 1000 - a, h: 1000 },
      ];
  }
}

/** The lines that can be dragged. */
export function dragLines(layoutId: string, lines: number[]): Line[] {
  const [a, b] = cleanLines(layoutId, lines);
  switch (layoutOf(layoutId).id) {
    case "thirds":
      return [
        { index: 0, axis: "x", at: a, from: 0, to: 1000 },
        { index: 1, axis: "x", at: b, from: 0, to: 1000 },
      ];
    case "left-two":
      return [
        { index: 0, axis: "x", at: a, from: 0, to: 1000 },
        { index: 1, axis: "y", at: b, from: a, to: 1000 },
      ];
    case "quad":
      return [
        { index: 0, axis: "x", at: a, from: 0, to: 1000 },
        { index: 1, axis: "y", at: b, from: 0, to: 1000 },
      ];
    case "rows":
      return [{ index: 0, axis: "y", at: a, from: 0, to: 1000 }];
    default:
      return [{ index: 0, axis: "x", at: a, from: 0, to: 1000 }];
  }
}

/** The lines with one of them moved to `at`; it stops short of the edges and of its neighbour. */
export function moveLine(layoutId: string, lines: number[], index: number, at: number): number[] {
  const next = cleanLines(layoutId, lines);
  let to = Math.min(LINE_MAX, Math.max(LINE_MIN, Math.round(at)));
  if (layoutOf(layoutId).id === "thirds") {
    to = index === 0 ? Math.min(to, next[1] - LINE_GAP) : Math.max(to, next[0] + LINE_GAP);
  }
  next[index] = to;
  return next;
}

/** The cells as the layout has them: blocks that are gone or cannot be shown leave theirs empty. */
export function liveCells(layoutId: string, cells: string[], blocks: Block[]): string[] {
  const shown = (id: string) => blocks.some((b) => b.id === id && b.kind !== "windows" && b.kind !== "split");
  return Array.from({ length: layoutOf(layoutId).cells }, (_, i) => (cells[i] && shown(cells[i]) ? cells[i] : ""));
}

/** The blocks that could still be given a cell. */
export function splitCandidates(cells: string[], blocks: Block[]): Block[] {
  return blocks.filter((b) => b.kind !== "windows" && b.kind !== "split" && !cells.includes(b.id));
}

/** The block put in a cell. From another cell it changes places with what was there; otherwise it takes its place. */
export function placeBlock(cells: string[], index: number, blockId: string): string[] {
  const next = [...cells];
  const from = next.indexOf(blockId);
  if (from === index) return cells;
  if (from >= 0) next[from] = next[index];
  next[index] = blockId;
  return next;
}

/** The cells for another layout: the blocks keep their order, and those there is no room for are left out. */
export function refitCells(cells: string[], layoutId: string): string[] {
  const count = layoutOf(layoutId).cells;
  if (cells.length <= count) return [...cells, ...Array<string>(count - cells.length).fill("")];
  const kept = cells.filter((c) => c !== "");
  return Array.from({ length: count }, (_, i) => kept[i] ?? "");
}
