/** Where the user was before being taken to a block that needs them, to go back to. */

/** A place in Flurry: the block on screen and, in a split block, the cell with the keyboard. */
export interface Place {
  workspaceId: string;
  blockId: string;
  /** The block in the front cell of a split block; null anywhere else. */
  cell: string | null;
}

export function samePlace(a: Place | null, b: Place | null): boolean {
  return !!a && !!b && a.workspaceId === b.workspaceId && a.blockId === b.blockId && a.cell === b.cell;
}

/**
 * The place to go back to after a jump from `here` to `landed`.
 *
 * Jumping on from where the last jump landed keeps the first place left, so
 * that going through several blocks that need the user still leads back to the
 * work they were taken from. A jump that goes nowhere changes nothing.
 */
export function placeToReturnTo(origin: Place | null, lastLanded: Place | null, here: Place, landed: Place): Place | null {
  if (samePlace(here, landed)) return origin;
  if (origin && samePlace(here, lastLanded)) return origin;
  return here;
}
