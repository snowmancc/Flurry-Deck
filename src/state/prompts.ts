/**
 * The system prompts there are. They are files the user may also change with
 * other programs, so they are read again whenever they are about to be shown
 * and when the window is come back to.
 */
import { create } from "zustand";
import { api, type Block, type Prompt } from "../lib/api";
import { promptFor } from "../lib/prompts";

interface PromptsStore {
  /** Null until read. */
  list: Prompt[] | null;
  load(): Promise<void>;
}

export const usePrompts = create<PromptsStore>((set) => ({
  list: null,
  async load() {
    const list = await api.promptsList().catch(() => null);
    if (list) set({ list });
  },
}));

/** The mark of the prompt a block would be started with now: "" for none, null when it cannot be had or is not yet known. */
export function currentMark(list: Prompt[] | null, block: Block): string | null {
  if (!block.prompt || promptFor(block.command) !== "yes") return "";
  const found = list?.find((p) => p.name === block.prompt);
  return found && !found.problem ? found.mark : null;
}
