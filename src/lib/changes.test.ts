import { describe, expect, it } from "vitest";
import type { ChangedFile } from "./api";
import { grouped, groupOf, isLarge, isNew, isSensitive, pathsLine, readSeen, seenAtLabel, seenNow, typedPath } from "./changes";

const file = (path: string, more: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  full: `C:\\p\\${path.replace(/\//g, "\\")}`,
  from: null,
  kind: "modified",
  added: 1,
  removed: 0,
  binary: false,
  size: 10,
  modified: 1000,
  ...more,
});

describe("groupOf", () => {
  it("puts what is read first in the first groups", () => {
    expect(["README.md", "docs/notes.TXT"].map(groupOf)).toEqual(["docs", "docs"]);
    expect(["package.json", "Cargo.toml", ".env", ".env.local", "project.godot", ".gitignore", "a/b.yml"].map(groupOf)).toEqual(
      Array(7).fill("config"),
    );
    expect(["src/main.rs", "player.gd", "App.tsx"].map(groupOf)).toEqual(["code", "code", "code"]);
    expect(["main.tscn", "icon.png", "Makefile", "res.tres"].map(groupOf)).toEqual(["other", "other", "other", "other"]);
  });
});

describe("isSensitive", () => {
  it("marks names that may hold secrets", () => {
    for (const name of [".env", "app/.env.production", "server.pem", "my.KEY", "cert.pfx", "id_rsa", "id_ed25519.pub", "client_secret.json", "aws-credentials", "Token.txt"]) {
      expect(isSensitive(name), name).toBe(true);
    }
  });
  it("leaves the rest", () => {
    for (const name of ["README.md", "keyboard.gd", "envelope.ts", "monkey.png", "src/main.rs"]) {
      expect(isSensitive(name), name).toBe(false);
    }
  });
});

describe("grouped", () => {
  it("keeps the order of the groups and of the paths, and leaves out empty groups", () => {
    const g = grouped([file("z.rs"), file("b.md"), file("a.md"), file("x.png")]);
    expect(g.map((x) => [x.group, x.files.map((f) => f.path)])).toEqual([
      ["docs", ["a.md", "b.md"]],
      ["code", ["z.rs"]],
      ["other", ["x.png"]],
    ]);
  });
});

describe("isLarge", () => {
  it("from a megabyte", () => {
    expect(isLarge(file("a", { size: 1024 * 1024 - 1 }))).toBe(false);
    expect(isLarge(file("a", { size: 1024 * 1024 }))).toBe(true);
  });
});

describe("what is new since it was seen", () => {
  it("is nothing before anything was seen", () => {
    expect(isNew(file("a.md"), null)).toBe(false);
  });
  it("is what came, or changed again, after", () => {
    const seen = seenNow([file("a.md"), file("b.md")]);
    expect(isNew(file("a.md"), seen)).toBe(false);
    expect(isNew(file("a.md", { modified: 2000 }), seen)).toBe(true);
    expect(isNew(file("a.md", { size: 11 }), seen)).toBe(true);
    expect(isNew(file("a.md", { kind: "deleted" }), seen)).toBe(true);
    expect(isNew(file("c.md"), seen)).toBe(true);
  });
  it("survives being kept and read back, and what cannot be read is never", () => {
    const files = seenNow([file("說明.md")]);
    expect(readSeen(JSON.stringify({ at: 1234, files }))).toEqual({ at: 1234, files });
    // As the first version kept it: the files alone, with no time.
    expect(readSeen(JSON.stringify(files))).toEqual({ at: null, files });
    expect(readSeen(null)).toBeNull();
    expect(readSeen("not json")).toBeNull();
    expect(readSeen("[1]")).toBeNull();
    expect(readSeen('{"a":{"kind":"modified"}}')).toEqual({ at: null, files: {} });
  });
  it("says when, with the day only when it was not today", () => {
    const now = new Date(2026, 11, 13, 15, 30).getTime();
    expect(seenAtLabel(new Date(2026, 11, 13, 9, 5).getTime(), now)).toBe("09:05");
    expect(seenAtLabel(new Date(2026, 11, 12, 23, 59).getTime(), now)).toBe("12/12 23:59");
  });
});

describe("typedPath", () => {
  it("is from the program's folder when inside it", () => {
    expect(typedPath("C:\\p\\src\\a.rs", "C:\\p")).toBe("src\\a.rs");
    expect(typedPath("C:\\p\\src\\a.rs", "c:/P/")).toBe("src\\a.rs");
  });
  it("is whole when outside, or only alike in name", () => {
    expect(typedPath("C:\\p\\a.rs", "C:\\q")).toBe("C:\\p\\a.rs");
    expect(typedPath("C:\\pp\\a.rs", "C:\\p")).toBe("C:\\pp\\a.rs");
  });
  it("is quoted when it has a space", () => {
    expect(typedPath("C:\\p\\my notes.md", "C:\\p")).toBe('"my notes.md"');
  });
  it("puts the words after the paths", () => {
    expect(pathsLine([file("a.log"), file("b/c.tmp")], "C:\\p", "這幾個不要提交")).toBe("a.log b\\c.tmp 這幾個不要提交");
    expect(pathsLine([file("a.log")], "C:\\p", "")).toBe("a.log");
  });
});
