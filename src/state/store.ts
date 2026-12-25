import { create } from "zustand";
import { api, errorMessage, type AppConfig, type Block, type Project, type Workspace } from "../lib/api";

export interface ConfirmRequest {
  title: string;
  message: string;
  /** An extra line, e.g. what will be ended. */
  detail?: string;
  okLabel: string;
  danger?: boolean;
}

export interface NameRequest {
  title: string;
  label: string;
  initial?: string;
  okLabel: string;
  /** The longest name that can be typed; 80 when not given. */
  maxLength?: number;
  /** How much of the initial text starts out selected (a file's name without its extension); all of it when not given. */
  selectTo?: number;
}

/** Setting up a new block in a project, or changing an existing one. */
export type BlockRequest = { projectId: string; block?: undefined } | { projectId?: undefined; block: Block };

export type Dialog =
  | { type: "confirm"; request: ConfirmRequest; resolve: (ok: boolean) => void }
  | { type: "name"; request: NameRequest; resolve: (name: string | null) => void }
  | { type: "block"; request: BlockRequest }
  | { type: "shortcuts" }
  | { type: "prompts" };

interface AppStore {
  loaded: boolean;
  config: AppConfig;
  error: string | null;
  /** Shown once when the saved settings could not be read. */
  notice: string | null;
  dialog: Dialog | null;

  load(): Promise<void>;
  /** Run a change on the backend and take over the settings it returns. */
  apply(change: () => Promise<AppConfig>): Promise<boolean>;
  setError(message: string | null): void;
  setNotice(message: string | null): void;
  confirm(request: ConfirmRequest): Promise<boolean>;
  askName(request: NameRequest): Promise<string | null>;
  openBlockDialog(request: BlockRequest): void;
  showShortcuts(): void;
  showPrompts(): void;
  closeDialog(): void;
}

export const useStore = create<AppStore>((set, get) => ({
  loaded: false,
  config: { workspaces: [], activeWorkspaceId: null },
  error: null,
  notice: null,
  dialog: null,

  async load() {
    try {
      const startup = await api.getStartup();
      set({
        loaded: true,
        config: startup.config,
        notice: startup.unreadableCopy
          ? `上次的設定檔無法讀取，已另存為 ${startup.unreadableCopy}，這次以空白設定啟動。`
          : null,
      });
    } catch (e) {
      set({ loaded: true, error: errorMessage(e) });
    }
  },

  async apply(change) {
    try {
      set({ config: await change(), error: null });
      return true;
    } catch (e) {
      set({ error: errorMessage(e) });
      return false;
    }
  },

  setError: (message) => set({ error: message }),
  setNotice: (message) => set({ notice: message }),

  confirm(request) {
    return new Promise((resolve) => {
      get().closeDialog();
      set({ dialog: { type: "confirm", request, resolve } });
    });
  },

  askName(request) {
    return new Promise((resolve) => {
      get().closeDialog();
      set({ dialog: { type: "name", request, resolve } });
    });
  },

  openBlockDialog(request) {
    get().closeDialog();
    set({ dialog: { type: "block", request } });
  },

  showShortcuts() {
    get().closeDialog();
    set({ dialog: { type: "shortcuts" } });
  },

  showPrompts() {
    get().closeDialog();
    set({ dialog: { type: "prompts" } });
  },

  /** Closing a question without answering it is a "no". */
  closeDialog() {
    const dialog = get().dialog;
    if (!dialog) return;
    set({ dialog: null });
    if (dialog.type === "confirm") dialog.resolve(false);
    if (dialog.type === "name") dialog.resolve(null);
  },
}));

export function activeWorkspace(config: AppConfig): Workspace | null {
  return config.workspaces.find((w) => w.id === config.activeWorkspaceId) ?? null;
}

export function blocksOf(workspace: Workspace | null): Block[] {
  return workspace?.projects.flatMap((p) => p.blocks) ?? [];
}

export function allBlocks(config: AppConfig): Block[] {
  return config.workspaces.flatMap((w) => blocksOf(w));
}

export function activeBlock(config: AppConfig): Block | null {
  const ws = activeWorkspace(config);
  return blocksOf(ws).find((b) => b.id === ws?.activeBlockId) ?? null;
}

/** Every block on screen: the one shown and, when it shows other blocks, those in its windows or cells. */
export function shownBlockIds(config: AppConfig): string[] {
  const block = activeBlock(config);
  if (!block) return [];
  const within = block.kind === "windows" ? block.panes.map((p) => p.blockId) : block.kind === "split" ? (block.cells ?? []).filter(Boolean) : [];
  return [block.id, ...within];
}

export function projectOfBlock(workspace: Workspace | null, blockId: string): Project | null {
  return workspace?.projects.find((p) => p.blocks.some((b) => b.id === blockId)) ?? null;
}
