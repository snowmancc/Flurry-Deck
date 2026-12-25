import { describe, expect, it } from "vitest";
import { goesOn, promptFor, promptNews } from "./prompts";

describe("which commands take a system prompt", () => {
  it("is those that start Claude Code", () => {
    for (const c of ["claude", " claude --resume", "claude --model opus", '"C:\\my tools\\Claude.exe" -c', "claude.cmd"]) expect(promptFor(c)).toBe("yes");
    for (const c of ["", "codex", "node claude.js", "claudette", "pwsh -c claude"]) expect(promptFor(c)).toBe("no");
  });

  it("is not those that bring their own", () => {
    for (const o of ["--system-prompt x", "--system-prompt=x", "--append-system-prompt x", "--append-system-prompt-file a.md", '--system-prompt-file="a b.md"'])
      expect(promptFor(`claude ${o}`)).toBe("own");
    // Another option that begins alike.
    expect(promptFor("claude --system-prompt-snapshot off")).toBe("yes");
  });
});

it("knows a command that goes on with a conversation by itself", () => {
  for (const c of ["claude -c", "claude --continue", "claude --resume", "claude -r abc", "claude --resume=abc"]) expect(goesOn(c)).toBe(true);
  for (const c of ["claude", "claude --chrome", "claude --model x"]) expect(goesOn(c)).toBe(false);
});

describe("what is said of a running block's prompt", () => {
  it("is nothing when the conversation goes by the prompt as it is", () => {
    expect(promptNews("a", "a", "a")).toBeNull();
    expect(promptNews("", "", "")).toBeNull();
  });

  it("is that it changed, was chosen or was taken away since the start", () => {
    expect(promptNews("b", "a", "a")).toBe("changed");
    expect(promptNews("a", "", "")).toBe("changed");
    expect(promptNews("", "a", "a")).toBe("changed");
  });

  it("is that an earlier conversation still goes by another", () => {
    expect(promptNews("b", "b", "a")).toBe("held");
    expect(promptNews("a", "a", "")).toBe("held");
    expect(promptNews("", "", "a")).toBe("held");
  });

  it("is nothing when the prompt cannot be had: the next start says so", () => {
    expect(promptNews(null, "a", "a")).toBeNull();
  });
});
