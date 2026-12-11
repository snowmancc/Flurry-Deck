import { describe, expect, it } from "vitest";
import type { Entry } from "./api";
import {
  affectedDirs,
  baseName,
  canMoveInto,
  formatSize,
  isMarkdown,
  isWithin,
  norm,
  parentOf,
  remap,
  resolveRelative,
  samePath,
  visibleRows,
} from "./filetree";

const dir = (path: string): Entry => ({ name: baseName(path), path, isDir: true, size: 0, modified: 0 });
const file = (path: string): Entry => ({ name: baseName(path), path, isDir: false, size: 1, modified: 0 });

describe("paths", () => {
  it("compares without regard to case, separators or a trailing separator", () => {
    expect(samePath("C:\\Proj\\Src\\", "c:/proj/src")).toBe(true);
    expect(samePath("C:\\proj", "C:\\proj2")).toBe(false);
    expect(norm("C:\\")).toBe("c:\\");
  });

  it("finds the folder and the name", () => {
    expect(parentOf("C:\\proj\\src\\main.rs")).toBe("C:\\proj\\src");
    expect(parentOf("C:\\proj\\src\\")).toBe("C:\\proj");
    expect(parentOf("C:\\proj")).toBe("C:\\");
    expect(baseName("C:\\proj\\src\\main.rs")).toBe("main.rs");
    expect(baseName("C:\\proj\\src\\")).toBe("src");
  });

  it("knows what lies inside a folder", () => {
    expect(isWithin("C:\\proj", "C:\\proj")).toBe(true);
    expect(isWithin("C:\\proj", "c:\\PROJ\\a\\b.txt")).toBe(true);
    expect(isWithin("C:\\proj", "C:\\proj-2\\a")).toBe(false);
    expect(isWithin("C:\\proj\\a", "C:\\proj")).toBe(false);
    expect(isWithin("C:\\", "C:\\anything")).toBe(true);
  });

  it("follows a rename or move", () => {
    expect(remap("C:\\p\\old\\deep\\x.md", "C:\\p\\old", "C:\\p\\new")).toBe("C:\\p\\new\\deep\\x.md");
    expect(remap("C:\\p\\old", "C:\\p\\old", "C:\\p\\sub\\old")).toBe("C:\\p\\sub\\old");
    expect(remap("C:\\p\\older\\x.md", "C:\\p\\old", "C:\\p\\new")).toBe("C:\\p\\older\\x.md");
  });

  it("refuses moves that go nowhere or into themselves", () => {
    expect(canMoveInto("C:\\p\\a.txt", "C:\\p\\src")).toBe(true);
    expect(canMoveInto("C:\\p\\src\\a.txt", "C:\\p")).toBe(true);
    expect(canMoveInto("C:\\p\\a.txt", "C:\\p")).toBe(false);
    expect(canMoveInto("C:\\p\\src", "C:\\p\\src")).toBe(false);
    expect(canMoveInto("C:\\p\\src", "C:\\p\\src\\deep")).toBe(false);
  });
});

describe("visibleRows", () => {
  const root = "C:\\p";
  const children = {
    "C:\\p": [dir("C:\\p\\docs"), dir("C:\\p\\src"), file("C:\\p\\README.md")],
    "C:\\p\\src": [dir("C:\\p\\src\\deep"), file("C:\\p\\src\\main.rs")],
    "C:\\p\\src\\deep": [file("C:\\p\\src\\deep\\x.txt")],
    "C:\\p\\docs": [file("C:\\p\\docs\\a.md")],
  };
  const shown = (expanded: string[]) =>
    visibleRows(root, children, expanded).map((r) => `${"  ".repeat(r.depth)}${r.entry.name}`);

  it("shows only the root's own entries while nothing is opened", () => {
    expect(shown([root])).toEqual(["docs", "src", "README.md"]);
  });

  it("puts an opened folder's entries under it, one step in", () => {
    expect(shown([root, "c:\\p\\SRC"])).toEqual(["docs", "src", "  deep", "  main.rs", "README.md"]);
    expect(shown([root, "C:\\p\\src", "C:\\p\\src\\deep"])).toEqual([
      "docs",
      "src",
      "  deep",
      "    x.txt",
      "  main.rs",
      "README.md",
    ]);
  });

  it("does not show what is under a closed folder, or not read yet", () => {
    expect(shown([root, "C:\\p\\src\\deep"])).toEqual(["docs", "src", "README.md"]);
    expect(visibleRows(root, { [root]: [dir("C:\\p\\new")] }, [root, "C:\\p\\new"])).toHaveLength(1);
    expect(visibleRows(root, {}, [root])).toEqual([]);
  });
});

describe("affectedDirs", () => {
  it("picks the shown folders a change may have altered", () => {
    const shown = ["C:\\p", "C:\\p\\src", "C:\\p\\docs"];
    expect(affectedDirs(["c:\\p\\src\\new.rs"], shown)).toEqual(["C:\\p\\src"]);
    // A folder that was itself created or removed: its parent's listing, and its own.
    expect(affectedDirs(["C:\\p\\docs"], shown)).toEqual(["C:\\p", "C:\\p\\docs"]);
    expect(affectedDirs(["C:\\p\\node_modules\\x\\y.js"], shown)).toEqual([]);
    expect(affectedDirs([], shown)).toEqual([]);
  });
});

describe("previews", () => {
  it("tells Markdown by its extension", () => {
    expect(isMarkdown("README.md")).toBe(true);
    expect(isMarkdown("notes.MARKDOWN")).toBe(true);
    expect(isMarkdown("md")).toBe(false);
    expect(isMarkdown("a.md.txt")).toBe(false);
  });

  it("writes sizes for people", () => {
    expect(formatSize(0)).toBe("0 B");
    expect(formatSize(1023)).toBe("1023 B");
    expect(formatSize(1536)).toBe("1.5 KB");
    expect(formatSize(250 * 1024)).toBe("250 KB");
    expect(formatSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("resolves a document's relative links to files beside it", () => {
    const doc = "C:\\p\\docs\\guide.md";
    expect(resolveRelative(doc, "pic.png")).toBe("C:\\p\\docs\\pic.png");
    expect(resolveRelative(doc, "./img/a%20b.png?raw=1#top")).toBe("C:\\p\\docs\\img\\a b.png");
    expect(resolveRelative(doc, "../assets/x.svg")).toBe("C:\\p\\assets\\x.svg");
    expect(resolveRelative(doc, "https://example.com/a.png")).toBeNull();
    expect(resolveRelative(doc, "#section")).toBeNull();
    expect(resolveRelative(doc, "C:\\other\\a.png")).toBeNull();
    expect(resolveRelative(doc, "/abs/a.png")).toBeNull();
    expect(resolveRelative(doc, "data:image/png;base64,AAAA")).toBeNull();
  });
});
