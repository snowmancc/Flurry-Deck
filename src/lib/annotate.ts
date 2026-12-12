/**
 * Marking a screenshot and giving it to an agent: a drawing surface that
 * belongs to no file and is gone when it is closed. It shares nothing with a
 * whiteboard block but the drawing component and the way a picture reaches an
 * agent (see `send.ts`); what it remembers is kept apart from a whiteboard's.
 */
import { create } from "zustand";
import { api } from "./api";

interface AnnotateState {
  open: boolean;
  /** Said for a moment after a picture was given. */
  said: string | null;
  show(): void;
  close(): void;
  say(words: string): void;
}

let saidTimer = 0;

export const useAnnotate = create<AnnotateState>((set) => ({
  open: false,
  said: null,
  show: () => set({ open: true }),
  close: () => set({ open: false }),
  say(words) {
    set({ said: words });
    window.clearTimeout(saidTimer);
    saidTimer = window.setTimeout(() => set({ said: null }), 2400);
  },
}));

/** A picture to be marked, at its own size. */
export interface Shot {
  dataURL: string;
  width: number;
  height: number;
}

/** What the backend hands over as a PNG: width and height, then the points. Null when it holds no picture. */
export function shotFromBytes(bytes: ArrayBuffer): Shot | null {
  if (bytes.byteLength < 12) return null;
  const head = new DataView(bytes, 0, 8);
  const width = head.getUint32(0, true);
  const height = head.getUint32(4, true);
  if (width === 0 || height === 0 || bytes.byteLength !== 8 + width * height * 4) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(bytes, 8), width, height), 0, 0);
  return { dataURL: canvas.toDataURL("image/png"), width, height };
}

/** The picture on the clipboard, if it holds one. */
export async function clipboardShot(): Promise<Shot | null> {
  return shotFromBytes(await api.clipboardPicture());
}

const TARGET_KEY = "flurry.annotate.sendTo";
const ENTER_KEY = "flurry.annotate.sendEnter";

/** The block a marked screenshot was last given to. */
export function lastShotTarget(): string | null {
  try {
    return localStorage.getItem(TARGET_KEY);
  } catch {
    return null;
  }
}

export function rememberShotTarget(blockId: string): void {
  try {
    localStorage.setItem(TARGET_KEY, blockId);
  } catch {
    // Not remembered: the first in the list is offered next time.
  }
}

/** Whether Enter was last asked to be pressed for the user here. Off until chosen. */
export function shotSendsAtOnce(): boolean {
  try {
    return localStorage.getItem(ENTER_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberShotAtOnce(on: boolean): void {
  try {
    localStorage.setItem(ENTER_KEY, on ? "1" : "0");
  } catch {
    // Not remembered: off next time.
  }
}
