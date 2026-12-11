import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("window", { matchMedia: () => ({ matches: true, addEventListener: () => {} }) });
vi.stubGlobal("document", { documentElement: { dataset: {} } });
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTheme: async () => {} }) }));

const { readChoice, resolveTheme } = await import("./theme");

describe("theme", () => {
  it("starts dark unless something else was picked", () => {
    expect(readChoice(null)).toBe("dark");
    expect(readChoice("nonsense")).toBe("dark");
    expect(readChoice("light")).toBe("light");
    expect(readChoice("system")).toBe("system");
  });

  it("follows Windows only when asked to", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});
