import { describe, expect, it } from "vitest";
import { boardFileName, flushBoards, parseScene, registerFlush } from "./board";

describe("parseScene", () => {
  it("reads a drawing and keeps only what belongs to it", () => {
    const scene = parseScene(
      JSON.stringify({
        type: "excalidraw",
        version: 2,
        elements: [{ id: "a", type: "rectangle" }],
        appState: { viewBackgroundColor: "#fff", gridSize: 20, collaborators: {}, zoom: { value: 3 } },
        files: { f1: { dataURL: "data:image/png;base64,AA" } },
      }),
    );
    expect(scene.elements).toHaveLength(1);
    expect(scene.appState).toEqual({ viewBackgroundColor: "#fff", gridSize: 20 });
    expect(Object.keys(scene.files)).toEqual(["f1"]);
  });

  it("takes an empty file as an empty drawing", () => {
    expect(parseScene("  \n")).toEqual({ elements: [], appState: {}, files: {} });
    expect(parseScene('{"type":"excalidraw","elements":[]}')).toEqual({ elements: [], appState: {}, files: {} });
  });

  it("refuses what is not a drawing", () => {
    for (const bad of ["not json", "[]", "42", '{"type":"other","elements":[]}', '{"type":"excalidraw"}']) {
      expect(() => parseScene(bad), bad).toThrow("不是白板檔");
    }
  });
});

describe("boardFileName", () => {
  it("suggests a file name from the block's name", () => {
    expect(boardFileName(" 點子 ")).toBe("點子.excalidraw");
    expect(boardFileName("a/b: c?")).toBe("a-b- c-.excalidraw");
    expect(boardFileName("v1.")).toBe("v1.excalidraw");
    expect(boardFileName("   ")).toBe("");
  });
});

describe("flushBoards", () => {
  it("writes every waiting save, and a failing one does not stop the others", async () => {
    const done: string[] = [];
    const offA = registerFlush("a", async () => void done.push("a"));
    registerFlush("b", async () => {
      throw new Error("disk full");
    });
    registerFlush("c", async () => void done.push("c"));
    await flushBoards();
    expect(done.sort()).toEqual(["a", "c"]);
    offA();
    done.length = 0;
    await flushBoards();
    expect(done).toEqual(["c"]);
  });
});
