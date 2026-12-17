/** Where to go back to after being taken to a block that needs the user. Kept while Flurry is open. */
import { create } from "zustand";
import type { Place } from "../lib/back";

interface BackStore {
  origin: Place | null;
  set: (origin: Place | null) => void;
}

export const useBack = create<BackStore>((set) => ({
  origin: null,
  set: (origin) => set({ origin }),
}));
