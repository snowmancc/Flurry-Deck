/** Reading a whiteboard's file: the Excalidraw format, kept as the component wrote it. */

export interface Scene {
  elements: unknown[];
  /** Only what belongs to the drawing itself, not to how it was last looked at. */
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

/** The parts of the saved view state that are properties of the drawing. */
const KEPT = ["viewBackgroundColor", "gridSize", "gridStep", "gridModeEnabled"];

/** The drawing in a file's text. Throws, with a message for the user, when it is not one. */
export function parseScene(content: string): Scene {
  if (content.trim() === "") return { elements: [], appState: {}, files: {} };
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    throw new Error("這個檔案的內容不是白板檔，無法開啟。");
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error("這個檔案的內容不是白板檔，無法開啟。");
  }
  const raw = data as Record<string, unknown>;
  if (raw.type !== "excalidraw" || !Array.isArray(raw.elements)) {
    throw new Error("這個檔案的內容不是白板檔，無法開啟。");
  }
  const state = typeof raw.appState === "object" && raw.appState !== null ? (raw.appState as Record<string, unknown>) : {};
  const files = typeof raw.files === "object" && raw.files !== null ? (raw.files as Record<string, unknown>) : {};
  return {
    elements: raw.elements,
    appState: Object.fromEntries(KEPT.filter((key) => key in state).map((key) => [key, state[key]])),
    files,
  };
}

/** The file name suggested for a whiteboard from its block's name. */
export function boardFileName(name: string): string {
  const clean = name.trim().replace(/[\\/:*?"<>|]/g, "-").replace(/\.+$/, "");
  return clean === "" ? "" : `${clean}.excalidraw`;
}

/** Saves waiting to be written, by block; closing Flurry writes them first. */
const flushers = new Map<string, () => Promise<void>>();

export function registerFlush(blockId: string, flush: () => Promise<void>): () => void {
  flushers.set(blockId, flush);
  return () => {
    if (flushers.get(blockId) === flush) flushers.delete(blockId);
  };
}

export async function flushBoards(): Promise<void> {
  await Promise.all([...flushers.values()].map((flush) => flush().catch(() => {})));
}
