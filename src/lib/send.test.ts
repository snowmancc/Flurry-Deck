import { describe, expect, it } from "vitest";
import { asTyped, PASTE_PICTURE, takesPictures, WORDS_MOST } from "./send";

describe("takesPictures", () => {
  it("is Claude Code, however it is written", () => {
    expect(takesPictures("claude")).toBe(true);
    expect(takesPictures("  claude --continue")).toBe(true);
    expect(takesPictures("claude.cmd --resume abc")).toBe(true);
    expect(takesPictures('"C:\\Program Files\\x\\Claude.exe" -p')).toBe(true);
  });
  it("is not a command line or another program", () => {
    expect(takesPictures("")).toBe(false);
    expect(takesPictures("pwsh")).toBe(false);
    expect(takesPictures("node claude.js")).toBe(false);
    expect(takesPictures("claudette")).toBe(false);
  });
});

describe("asTyped", () => {
  it("keeps the words on one line, so nothing is sent off", () => {
    expect(asTyped("  照這張圖\r\n實作\t狀態機 ")).toBe("照這張圖 實作 狀態機");
  });
  it("leaves out what a terminal would act on", () => {
    expect(asTyped("a\x1b[2Jb\x03c\x7f")).toBe("a[2Jbc");
    expect(asTyped(`x${PASTE_PICTURE}y`)).toBe("xvy");
  });
  it("is cut at a length", () => {
    expect(asTyped("字".repeat(WORDS_MOST + 50))).toHaveLength(WORDS_MOST);
  });
});
