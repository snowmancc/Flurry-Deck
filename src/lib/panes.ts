/** The windows of a windows block: where they are, and how moving and sizing change them. */
import type { Block, Pane } from "./api";

export const MIN_W = 260;
export const MIN_H = 160;
const NEW_W = 640;
const NEW_H = 420;
/** How far each new window is set off from the one before. */
const STEP = 28;

/** How large the surface can be shown, in percent, and the steps the buttons take. */
export const ZOOM_MIN = 20;
export const ZOOM_MAX = 150;
const ZOOM_STEPS = [20, 25, 33, 50, 67, 75, 100, 125, 150];

export interface Layout {
  panes: Pane[];
  panX: number;
  panY: number;
  /** In percent. */
  zoom: number;
}

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(zoom)));
}

/** The next step larger (1) or smaller (-1). */
export function zoomStep(zoom: number, direction: 1 | -1): number {
  const next = direction > 0 ? ZOOM_STEPS.find((s) => s > zoom) : [...ZOOM_STEPS].reverse().find((s) => s < zoom);
  return next ?? zoom;
}

/**
 * The layout shown at another size, with the point of the view at (cx, cy)
 * staying over the same spot of the surface.
 */
export function zoomAt(layout: Layout, zoom: number, cx: number, cy: number): Layout {
  const next = clampZoom(zoom);
  const ratio = next / layout.zoom;
  return {
    ...layout,
    zoom: next,
    panX: Math.round(cx - (cx - layout.panX) * ratio),
    panY: Math.round(cy - (cy - layout.panY) * ratio),
  };
}

/** The windows whose block is still there to show. */
export function livePanes(panes: Pane[], blocks: Block[]): Pane[] {
  return panes.filter((p) => blocks.some((b) => b.id === p.blockId && b.kind !== "windows" && b.kind !== "split"));
}

/** The blocks that could still be given a window. */
export function candidates(panes: Pane[], blocks: Block[]): Block[] {
  return blocks.filter((b) => b.kind !== "windows" && b.kind !== "split" && !panes.some((p) => p.blockId === b.id));
}

/**
 * A window for the block, in front of the others. `at` is where its top left
 * corner goes on the surface; without it, a free-looking spot in view.
 */
export function addPane(layout: Layout, blockId: string, at?: { x: number; y: number }): Pane[] {
  if (layout.panes.some((p) => p.blockId === blockId)) return raise(layout.panes, blockId);
  let x = at ? at.x : ((32 - layout.panX) * 100) / layout.zoom;
  let y = at ? at.y : ((32 - layout.panY) * 100) / layout.zoom;
  if (!at) {
    // Not exactly on top of one that is already there.
    while (layout.panes.some((p) => p.x === x && p.y === y)) {
      x += STEP;
      y += STEP;
    }
  }
  return [...layout.panes, { blockId, x: Math.round(x), y: Math.round(y), w: NEW_W, h: NEW_H }];
}

export function removePane(panes: Pane[], blockId: string): Pane[] {
  return panes.filter((p) => p.blockId !== blockId);
}

/** The same windows with this one in front (last). */
export function raise(panes: Pane[], blockId: string): Pane[] {
  const at = panes.findIndex((p) => p.blockId === blockId);
  if (at < 0 || at === panes.length - 1) return panes;
  return [...panes.slice(0, at), ...panes.slice(at + 1), panes[at]];
}

export function movePane(pane: Pane, dx: number, dy: number): Pane {
  return { ...pane, x: Math.round(pane.x + dx), y: Math.round(pane.y + dy) };
}

/**
 * The window after dragging some of its edges ("n", "s", "e", "w", or two of
 * them for a corner) by this much. It never gets smaller than the least size:
 * the opposite edge stays where it is.
 */
export function resizePane(pane: Pane, edges: string, dx: number, dy: number): Pane {
  let { x, y, w, h } = pane;
  if (edges.includes("e")) w = Math.max(MIN_W, pane.w + dx);
  if (edges.includes("s")) h = Math.max(MIN_H, pane.h + dy);
  if (edges.includes("w")) {
    w = Math.max(MIN_W, pane.w - dx);
    x = pane.x + pane.w - w;
  }
  if (edges.includes("n")) {
    h = Math.max(MIN_H, pane.h - dy);
    y = pane.y + pane.h - h;
  }
  return { ...pane, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/** Where the surface must be for this window's corner to sit near the view's. */
export function panTo(pane: Pane, zoom = 100): { panX: number; panY: number } {
  return { panX: Math.round(32 - (pane.x * zoom) / 100), panY: Math.round(32 - (pane.y * zoom) / 100) };
}

/** Bringing a window of the windows block on screen in front and into view. */
let focuser: ((blockId: string) => void) | null = null;

export function setPaneFocuser(next: ((blockId: string) => void) | null): void {
  focuser = next;
}

export function focusPane(blockId: string): void {
  focuser?.(blockId);
}

/** The block in the front cell of the split block on screen, if any. */
export function frontCell(): string | null {
  return document.querySelector<HTMLElement>(".split-cell.is-front")?.dataset.block ?? null;
}

/** At this size or smaller a terminal cannot be read: its window shows a card of its state instead. */
export const CARD_ZOOM = 40;

/** A block dragged from the list and let go over the windows block on screen. */
type DropTarget = (blockId: string, clientX: number, clientY: number) => void;
let target: DropTarget | null = null;

export function setDropTarget(next: DropTarget | null): void {
  target = next;
}

export function dropOnWindows(blockId: string, clientX: number, clientY: number): void {
  target?.(blockId, clientX, clientY);
}
