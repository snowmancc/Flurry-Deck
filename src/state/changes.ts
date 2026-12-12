/**
 * The lists of every changes block, kept up to date whether the block is on
 * screen or not: the side list says how many files each has changed.
 */
import { create } from "zustand";
import { api, errorMessage, type AppConfig, type Listed } from "../lib/api";
import { readSeen, seenNow, type Seen, type SeenRecord } from "../lib/changes";
import { allBlocks, useStore } from "./store";

interface ChangesStore {
  lists: Record<string, Listed>;
  /** What the user had seen when they last said so: null when never, undefined until read. */
  seen: Record<string, Seen | null | undefined>;
  /** When they last said so: null when never, or not known. */
  seenAt: Record<string, number | null>;
  /** The folder each block is being kept for. */
  kept: Record<string, string>;

  listed(listed: Listed): void;
  /** Keep every changes block of the settings, and only those. */
  sync(config: AppConfig): void;
  /** Look again now at these blocks. */
  look(blockIds: string[]): void;
  loadSeen(blockId: string): Promise<void>;
  /** The user has seen everything listed now. */
  seeAll(blockId: string): Promise<void>;
}

export const useChanges = create<ChangesStore>((set, get) => ({
  lists: {},
  seen: {},
  seenAt: {},
  kept: {},

  listed(listed) {
    // A list for a folder the block no longer has is not its list.
    if (get().kept[listed.blockId] !== listed.folder) return;
    set((s) => ({ lists: { ...s.lists, [listed.blockId]: listed } }));
  },

  sync(config) {
    const blocks = allBlocks(config).filter((b) => b.kind === "changes");
    const kept = { ...get().kept };
    const lists = { ...get().lists };
    const alive = new Set(blocks.map((b) => b.id));
    for (const id of Object.keys(kept)) {
      if (!alive.has(id)) {
        delete kept[id];
        delete lists[id];
      }
    }
    for (const b of blocks) {
      if (kept[b.id] === b.cwd) continue;
      kept[b.id] = b.cwd;
      delete lists[b.id];
      void api
        .changesWatch(b.id)
        .then((last) => last && get().kept[b.id] === b.cwd && get().listed(last))
        .catch(() => {});
    }
    set({ kept, lists });
  },

  look(blockIds) {
    for (const id of blockIds) if (get().kept[id] !== undefined) void api.changesLook(id).catch(() => {});
  },

  async loadSeen(blockId) {
    if (get().seen[blockId] !== undefined) return;
    let record: SeenRecord | null = null;
    try {
      record = readSeen(await api.changesSeenRead(blockId));
    } catch {
      // Not read: nothing is marked as new.
    }
    set((s) => ({
      seen: { ...s.seen, [blockId]: record?.files ?? null },
      seenAt: { ...s.seenAt, [blockId]: record?.at ?? null },
    }));
  },

  async seeAll(blockId) {
    const list = get().lists[blockId];
    if (!list || list.state !== "ok") return;
    const record: SeenRecord = { at: Date.now(), files: seenNow(list.files) };
    set((s) => ({ seen: { ...s.seen, [blockId]: record.files }, seenAt: { ...s.seenAt, [blockId]: record.at } }));
    try {
      await api.changesSeenWrite(blockId, JSON.stringify(record));
    } catch (e) {
      // Kept for now, but not after Flurry is closed.
      useStore.getState().setError(`無法記下看過的檔案：${errorMessage(e)}`);
    }
  },
}));
