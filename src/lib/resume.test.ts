import { describe, expect, it } from "vitest";
import { findResume } from "./resume";

const id = "1f2e3d4c-5b6a-4789-8abc-def012345678";

describe("findResume", () => {
  it("reads what Claude Code says as it ends", () => {
    expect(findResume(`bye\n\nResume this session with:\nclaude --resume ${id}\n`)).toBe(`claude --resume ${id}`);
  });

  it("reads what Codex says", () => {
    expect(findResume(`To continue this session, run codex resume ${id}`)).toBe(`codex resume ${id}`);
  });

  it("takes the last one", () => {
    const later = "11111111-2222-3333-4444-555555555555";
    expect(findResume(`claude --resume ${id}\n...\nclaude --resume ${later}`)).toBe(`claude --resume ${later}`);
  });

  it("takes nothing else", () => {
    expect(findResume("")).toBeNull();
    expect(findResume("claude --resume")).toBeNull();
    expect(findResume("claude --resume my-notes")).toBeNull();
    expect(findResume(`notclaude --resume ${id}`)).toBeNull();
    expect(findResume(`claude --resume ${id}; rm -rf x`)).toBe(`claude --resume ${id}`);
  });
});
