/**
 * Focus mode: the window fills the screen without its own bar and buttons, the
 * list at the side is put away, and only the block being worked in is left.
 * It is never kept: Flurry always opens as usual.
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { create } from "zustand";

interface FocusState {
  on: boolean;
  set(on: boolean): Promise<void>;
  toggle(): Promise<void>;
}

export const useFocus = create<FocusState>((set, get) => ({
  on: false,
  async set(on) {
    if (on === get().on) return;
    set({ on });
    document.documentElement.toggleAttribute("data-focus", on);
    try {
      await getCurrentWindow().setFullscreen(on);
    } catch {
      // The window stays as it is; the list is put away all the same.
    }
    // What is shown measures itself against the window.
    window.dispatchEvent(new Event("resize"));
  },
  toggle() {
    return get().set(!get().on);
  },
}));
