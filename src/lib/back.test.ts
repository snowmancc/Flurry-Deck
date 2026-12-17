import { describe, expect, it } from "vitest";
import { placeToReturnTo, samePlace, type Place } from "./back";

const at = (blockId: string, cell: string | null = null, workspaceId = "w1"): Place => ({ workspaceId, blockId, cell });

describe("samePlace", () => {
  it("tells cells of one split block apart", () => {
    expect(samePlace(at("split", "a"), at("split", "a"))).toBe(true);
    expect(samePlace(at("split", "a"), at("split", "b"))).toBe(false);
    expect(samePlace(at("a"), at("a", null, "w2"))).toBe(false);
    expect(samePlace(null, at("a"))).toBe(false);
  });
});

describe("placeToReturnTo", () => {
  it("is where the user was when first taken away", () => {
    expect(placeToReturnTo(null, null, at("work"), at("agent"))).toEqual(at("work"));
  });

  it("stays the first place while jumping on from block to block", () => {
    const origin = placeToReturnTo(null, null, at("work"), at("agent1"));
    expect(placeToReturnTo(origin, at("agent1"), at("agent1"), at("agent2"))).toEqual(at("work"));
  });

  it("is the new place once the user has moved by themselves", () => {
    expect(placeToReturnTo(at("work"), at("agent1"), at("elsewhere"), at("agent2"))).toEqual(at("elsewhere"));
  });

  it("keeps the cell of a split block", () => {
    expect(placeToReturnTo(null, null, at("split", "a"), at("split", "b"))).toEqual(at("split", "a"));
  });

  it("is unchanged by a jump that goes nowhere", () => {
    expect(placeToReturnTo(at("work"), at("agent"), at("split", "a"), at("split", "a"))).toEqual(at("work"));
  });
});
