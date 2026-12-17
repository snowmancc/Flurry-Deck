import { describe, expect, it } from "vitest";
import { keysLabel, SHORTCUTS } from "./shortcuts";

describe("the table of shortcuts", () => {
  it("has the shortcuts that work anywhere, the way back among them", () => {
    const anywhere = SHORTCUTS[0].shortcuts.map((s) => keysLabel(s.keys));
    expect(anywhere).toEqual(["Ctrl+Shift+A", "Ctrl+Shift+B", "Ctrl+Shift+S", "F11", "Esc"]);
  });

  it("lists no key twice in one place, and says what each does", () => {
    for (const group of SHORTCUTS) {
      const labels = group.shortcuts.map((s) => keysLabel(s.keys));
      expect(new Set(labels).size).toBe(labels.length);
      for (const s of group.shortcuts) expect(s.what.trim()).not.toBe("");
    }
  });
});
