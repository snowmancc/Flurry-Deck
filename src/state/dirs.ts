/** What each directory block shows: opened folders, their listings, the chosen entry. Kept while Flurry is open. */
import { create } from "zustand";
import { api, errorMessage, isAppError, type DirChanges, type Entry } from "../lib/api";
import { affectedDirs, isWithin, norm, remap, samePath } from "../lib/filetree";

export interface DirState {
  /** The block's folder; a block whose folder was changed starts afresh. */
  root: string;
  /** Listings by folder path, for the root and the opened folders. */
  children: Record<string, Entry[]>;
  /** Opened folders; the root is always one of them. */
  expanded: string[];
  selected: Entry | null;
  /** Why a folder could not be listed. */
  errors: Record<string, string>;
  /** Goes up whenever the chosen file may have changed on disk. */
  previewTick: number;
}

interface DirsStore {
  dirs: Record<string, DirState>;

  /** The block came on screen: set it up if needed and read what is shown again. */
  open(blockId: string, root: string): Promise<void>;
  toggle(blockId: string, dir: string): Promise<void>;
  /** Open the folders leading to `dir`, and `dir` itself. */
  reveal(blockId: string, dir: string): Promise<void>;
  select(blockId: string, entry: Entry | null): void;
  /** Read every shown folder again. */
  refresh(blockId: string): Promise<void>;
  /** Other programs changed these paths. */
  changed(changes: DirChanges): Promise<void>;
  /** Something was renamed or moved by the block itself. */
  relocated(blockId: string, from: string, to: string): Promise<void>;
  /** Something was removed by the block itself. */
  removed(blockId: string, path: string): Promise<void>;
  forget(blockId: string): void;
}

function without<T>(record: Record<string, T>, drop: (key: string) => boolean): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !drop(key)));
}

export const useDirs = create<DirsStore>((set, get) => {
  const patch = (blockId: string, change: (state: DirState) => Partial<DirState>) => {
    const current = get().dirs[blockId];
    if (!current) return;
    set({ dirs: { ...get().dirs, [blockId]: { ...current, ...change(current) } } });
  };

  const load = async (blockId: string, dir: string) => {
    const root = get().dirs[blockId]?.root;
    if (root === undefined) return;
    try {
      const entries = await api.dirList(blockId, dir);
      patch(blockId, (s) => {
        // The block was given another folder while this was being read.
        if (s.root !== root) return {};
        const selected = s.selected;
        // Keep the chosen entry's details (size, time) up to date.
        const fresh = selected && entries.find((e) => samePath(e.path, selected.path));
        return {
          children: { ...s.children, [dir]: entries },
          errors: without(s.errors, (key) => key === dir),
          selected: fresh ?? selected,
        };
      });
    } catch (e) {
      patch(blockId, (s) => {
        if (s.root !== root) return {};
        const gone = isAppError(e) && e.kind === "not_found" && !samePath(dir, s.root);
        if (gone) {
          // The folder is no longer there: it simply leaves the tree.
          return {
            children: without(s.children, (key) => isWithin(dir, key)),
            expanded: s.expanded.filter((d) => !isWithin(dir, d)),
            errors: without(s.errors, (key) => isWithin(dir, key)),
            selected: s.selected && isWithin(dir, s.selected.path) ? null : s.selected,
          };
        }
        return {
          children: without(s.children, (key) => key === dir),
          errors: { ...s.errors, [dir]: errorMessage(e) },
        };
      });
    }
  };

  const loadAll = async (blockId: string, dirs: string[]) => {
    // Outer folders first, so one that is gone takes its inner ones with it.
    const ordered = [...dirs].sort((a, b) => a.length - b.length);
    for (const dir of ordered) {
      if (get().dirs[blockId]?.expanded.some((d) => samePath(d, dir))) await load(blockId, dir);
    }
    // An entry that is no longer listed is no longer chosen.
    patch(blockId, (s) => {
      const selected = s.selected;
      if (!selected) return {};
      const listed = Object.values(s.children).some((list) => list.some((e) => samePath(e.path, selected.path)));
      return listed ? {} : { selected: null };
    });
  };

  return {
    dirs: {},

    async open(blockId, root) {
      const current = get().dirs[blockId];
      if (!current || current.root !== root) {
        const fresh: DirState = { root, children: {}, expanded: [root], selected: null, errors: {}, previewTick: 0 };
        set({ dirs: { ...get().dirs, [blockId]: fresh } });
      }
      await get().refresh(blockId);
    },

    async toggle(blockId, dir) {
      const state = get().dirs[blockId];
      if (!state || samePath(dir, state.root)) return;
      if (state.expanded.some((d) => samePath(d, dir))) {
        patch(blockId, (s) => ({ expanded: s.expanded.filter((d) => !samePath(d, dir)) }));
        return;
      }
      patch(blockId, (s) => ({ expanded: [...s.expanded, dir] }));
      await load(blockId, dir);
    },

    async reveal(blockId, dir) {
      const state = get().dirs[blockId];
      if (!state || !isWithin(state.root, dir)) return;
      // From the root inwards: each folder on the way, spelled as the tree spells it.
      const rest = dir.slice(state.root.replace(/[\\/]+$/, "").length).split(/[\\/]/).filter(Boolean);
      let at = state.root.replace(/[\\/]+$/, "");
      for (const part of rest) {
        at = `${at}\\${part}`;
        const path = at;
        if (get().dirs[blockId]?.expanded.some((d) => samePath(d, path))) continue;
        patch(blockId, (s) => ({ expanded: [...s.expanded, path] }));
        await load(blockId, path);
      }
    },

    select(blockId, entry) {
      patch(blockId, () => ({ selected: entry }));
    },

    async refresh(blockId) {
      const state = get().dirs[blockId];
      if (!state) return;
      await loadAll(blockId, state.expanded);
      patch(blockId, (s) => ({ previewTick: s.previewTick + 1 }));
    },

    async changed(changes) {
      const state = get().dirs[changes.blockId];
      if (!state) return;
      if (changes.all) return get().refresh(changes.blockId);
      await loadAll(changes.blockId, affectedDirs(changes.paths, state.expanded));
      const selected = get().dirs[changes.blockId]?.selected;
      if (selected && changes.paths.some((p) => norm(p) === norm(selected.path))) {
        patch(changes.blockId, (s) => ({ previewTick: s.previewTick + 1 }));
      }
    },

    async relocated(blockId, from, to) {
      patch(blockId, (s) => ({
        children: without(s.children, (key) => isWithin(from, key)),
        errors: without(s.errors, (key) => isWithin(from, key)),
        expanded: s.expanded.map((d) => remap(d, from, to)),
        selected: s.selected ? { ...s.selected, path: remap(s.selected.path, from, to) } : null,
      }));
      await get().refresh(blockId);
    },

    async removed(blockId, path) {
      patch(blockId, (s) => ({
        children: without(s.children, (key) => isWithin(path, key)),
        errors: without(s.errors, (key) => isWithin(path, key)),
        expanded: s.expanded.filter((d) => !isWithin(path, d)),
        selected: s.selected && isWithin(path, s.selected.path) ? null : s.selected,
      }));
      await get().refresh(blockId);
    },

    forget(blockId) {
      if (blockId in get().dirs) set({ dirs: without(get().dirs, (key) => key === blockId) });
    },
  };
});
