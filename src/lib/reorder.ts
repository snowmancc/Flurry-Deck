/**
 * Where a dragged item would land, worked out from where the rows of the
 * side bar are on screen. Positions are given as "just before this item, or
 * last when there is none", which is also how the backend takes them.
 */

export interface Span {
  top: number;
  bottom: number;
}

export type Row =
  | ({ type: "project"; id: string } & Span)
  | ({ type: "block"; id: string; projectId: string } & Span);

export interface BlockDrop {
  projectId: string;
  /** The block to land just before; null for the end of the project. */
  before: string | null;
  /** Where to draw the line that shows the landing place. */
  lineY: number;
}

export interface ProjectDrop {
  /** The project to land just before; null for the end. */
  before: string | null;
  lineY: number;
}

/** The row under `y`, or the nearest one when `y` is outside them all. */
function rowAt<T extends Span>(rows: T[], y: number): T | null {
  if (rows.length === 0) return null;
  let best = rows[0];
  let bestDistance = Infinity;
  for (const row of rows) {
    if (y >= row.top && y < row.bottom) return row;
    const distance = y < row.top ? row.top - y : y - row.bottom;
    if (distance < bestDistance) {
      best = row;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Where the block `draggedId` lands when let go at `y`. `rows` are the
 * project headings and the visible blocks, from top to bottom. Over the upper
 * half of a block it lands before it, over the lower half after it; over a
 * project's heading it becomes that project's first block.
 */
export function blockDrop(rows: Row[], y: number, draggedId: string): BlockDrop | null {
  const over = rowAt(rows, y);
  if (!over) return null;
  const blocksOf = (projectId: string) =>
    rows.filter((r) => r.type === "block" && r.projectId === projectId && r.id !== draggedId);

  if (over.type === "project") {
    const first = blocksOf(over.id)[0];
    return { projectId: over.id, before: first?.id ?? null, lineY: over.bottom };
  }
  const upper = y < (over.top + over.bottom) / 2;
  if (upper && over.id !== draggedId) {
    return { projectId: over.projectId, before: over.id, lineY: over.top };
  }
  // After this row: before the next block of the project, if there is one.
  const all = rows.filter((r) => r.type === "block" && r.projectId === over.projectId);
  const next = all.slice(all.findIndex((r) => r.id === over.id) + 1).find((r) => r.id !== draggedId);
  return {
    projectId: over.projectId,
    before: next?.id ?? null,
    lineY: upper ? over.top : over.bottom,
  };
}

/**
 * Where the project `draggedId` lands when let go at `y`. `sections` are the
 * whole projects (heading and blocks), from top to bottom.
 */
export function projectDrop(
  sections: Array<{ id: string } & Span>,
  y: number,
  draggedId: string,
): ProjectDrop | null {
  const over = rowAt(sections, y);
  if (!over) return null;
  const upper = y < (over.top + over.bottom) / 2;
  if (upper && over.id !== draggedId) return { before: over.id, lineY: over.top };
  const next = sections.slice(sections.findIndex((s) => s.id === over.id) + 1).find((s) => s.id !== draggedId);
  return { before: next?.id ?? null, lineY: upper ? over.top : over.bottom };
}

/** Whether landing there would leave the list of ids as it is. */
export function staysInPlace(ids: string[], draggedId: string, before: string | null): boolean {
  const at = ids.indexOf(draggedId);
  if (at < 0) return false;
  const next = ids[at + 1] ?? null;
  return before === next;
}
