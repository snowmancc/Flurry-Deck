import { describe, expect, it } from "vitest";
import { blockDrop, projectDrop, staysInPlace, type Row } from "./reorder";

/**
 * Project p1 (heading 0–30) with blocks a, b, c (30 px each), then project
 * p2 (heading 120–150) with block x, then an empty project p3 (180–210).
 */
const rows: Row[] = [
  { type: "project", id: "p1", top: 0, bottom: 30 },
  { type: "block", id: "a", projectId: "p1", top: 30, bottom: 60 },
  { type: "block", id: "b", projectId: "p1", top: 60, bottom: 90 },
  { type: "block", id: "c", projectId: "p1", top: 90, bottom: 120 },
  { type: "project", id: "p2", top: 120, bottom: 150 },
  { type: "block", id: "x", projectId: "p2", top: 150, bottom: 180 },
  { type: "project", id: "p3", top: 180, bottom: 210 },
];

describe("blockDrop", () => {
  it("lands before a block from its upper half and after it from its lower half", () => {
    expect(blockDrop(rows, 65, "c")).toEqual({ projectId: "p1", before: "b", lineY: 60 });
    expect(blockDrop(rows, 85, "a")).toEqual({ projectId: "p1", before: "c", lineY: 90 });
    // After the last block of a project: the end.
    expect(blockDrop(rows, 115, "a")).toEqual({ projectId: "p1", before: null, lineY: 120 });
  });

  it("skips the dragged block when looking for what comes next", () => {
    // Below a, with b being dragged: the next one is c, not b itself.
    expect(blockDrop(rows, 55, "b")).toEqual({ projectId: "p1", before: "c", lineY: 60 });
    // On the dragged block itself: where it already is.
    expect(blockDrop(rows, 65, "b")).toEqual({ projectId: "p1", before: "c", lineY: 60 });
    expect(blockDrop(rows, 85, "b")).toEqual({ projectId: "p1", before: "c", lineY: 90 });
  });

  it("becomes the first block of a project when over its heading", () => {
    expect(blockDrop(rows, 130, "a")).toEqual({ projectId: "p2", before: "x", lineY: 150 });
    expect(blockDrop(rows, 190, "a")).toEqual({ projectId: "p3", before: null, lineY: 210 });
    // Over its own project's heading, the first other block is next.
    expect(blockDrop(rows, 10, "a")).toEqual({ projectId: "p1", before: "b", lineY: 30 });
  });

  it("moves between projects", () => {
    expect(blockDrop(rows, 155, "a")).toEqual({ projectId: "p2", before: "x", lineY: 150 });
    expect(blockDrop(rows, 175, "a")).toEqual({ projectId: "p2", before: null, lineY: 180 });
  });

  it("uses the nearest row when outside them all", () => {
    expect(blockDrop(rows, -50, "c")).toEqual({ projectId: "p1", before: "a", lineY: 30 });
    expect(blockDrop(rows, 900, "a")).toEqual({ projectId: "p3", before: null, lineY: 210 });
    expect(blockDrop([], 10, "a")).toBeNull();
  });
});

describe("projectDrop", () => {
  const sections = [
    { id: "p1", top: 0, bottom: 120 },
    { id: "p2", top: 120, bottom: 180 },
    { id: "p3", top: 180, bottom: 210 },
  ];

  it("lands before or after the project it is over", () => {
    expect(projectDrop(sections, 10, "p3")).toEqual({ before: "p1", lineY: 0 });
    expect(projectDrop(sections, 100, "p3")).toEqual({ before: "p2", lineY: 120 });
    expect(projectDrop(sections, 200, "p1")).toEqual({ before: null, lineY: 210 });
    expect(projectDrop(sections, 130, "p1")).toEqual({ before: "p2", lineY: 120 });
  });

  it("skips the dragged project when looking for what comes next", () => {
    expect(projectDrop(sections, 100, "p2")).toEqual({ before: "p3", lineY: 120 });
    expect(projectDrop(sections, 130, "p2")).toEqual({ before: "p3", lineY: 120 });
    expect(projectDrop([], 0, "p1")).toBeNull();
  });
});

describe("staysInPlace", () => {
  it("is true only for the place the item already has", () => {
    const ids = ["a", "b", "c"];
    expect(staysInPlace(ids, "b", "c")).toBe(true);
    expect(staysInPlace(ids, "c", null)).toBe(true);
    expect(staysInPlace(ids, "b", "a")).toBe(false);
    expect(staysInPlace(ids, "b", null)).toBe(false);
    // Coming from another list is always a move.
    expect(staysInPlace(ids, "z", null)).toBe(false);
  });
});
