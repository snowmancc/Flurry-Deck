/**
 * The terminal views, one per CLI block. Each lives in its own element that
 * is moved into the main area while its block is shown and kept (with its
 * output) while hidden, so switching blocks loses nothing.
 */
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { api, type SessionInfo } from "./api";
import { useTheme, type Theme } from "./theme";

interface Entry {
  term: Terminal;
  fit: FitAddon;
  el: HTMLDivElement;
  opened: boolean;
  sessionId: string | null;
}

export interface TerminalEvents {
  /** The block's program printed something. */
  onOutput: (blockId: string) => void;
  /** The block's terminal rang its bell. */
  onBell: (blockId: string) => void;
  /** The user pressed a key in the block's terminal. */
  onKey: (blockId: string) => void;
}

/** The terminal in each look. The light one names every colour: the usual bright ones vanish on white. */
const COLORS: Record<Theme, ITheme> = {
  dark: {
    background: "#0e1218",
    foreground: "#dde5ee",
    cursor: "#9fd0ff",
    selectionBackground: "#2c4a6e",
  },
  light: {
    background: "#fbfcfe",
    foreground: "#27313d",
    cursor: "#1c66b5",
    cursorAccent: "#fbfcfe",
    selectionBackground: "#bcd6f5",
    black: "#27313d",
    red: "#c4303c",
    green: "#1a7f55",
    yellow: "#8f6200",
    blue: "#1c66b5",
    magenta: "#8f3fb0",
    cyan: "#0f7b8a",
    white: "#6b7888",
    brightBlack: "#7b8797",
    brightRed: "#d9434f",
    brightGreen: "#1c8f61",
    brightYellow: "#a4700c",
    brightBlue: "#2a7fd6",
    brightMagenta: "#a653c9",
    brightCyan: "#1391a3",
    brightWhite: "#3b4756",
  },
};

const entries = new Map<string, Entry>();

useTheme.subscribe((state, before) => {
  if (state.theme === before.theme) return;
  for (const e of entries.values()) e.term.options.theme = COLORS[state.theme];
});
let events: TerminalEvents = { onOutput: () => {}, onBell: () => {}, onKey: () => {} };

export function setTerminalEvents(next: TerminalEvents): void {
  events = next;
}

function entry(blockId: string): Entry {
  const existing = entries.get(blockId);
  if (existing) return existing;

  const el = document.createElement("div");
  el.className = "terminal-host";
  const term = new Terminal({
    fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace',
    fontSize: 13,
    cursorBlink: true,
    scrollback: 10000,
    theme: COLORS[useTheme.getState().theme],
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const created: Entry = { term, fit, el, opened: false, sessionId: null };

  term.onData((data) => {
    if (created.sessionId) api.sessionWrite(created.sessionId, data).catch(() => {});
  });
  term.onResize(({ cols, rows }) => {
    if (created.sessionId) api.sessionResize(created.sessionId, cols, rows).catch(() => {});
  });
  // The bell as the terminal understood it: titles are also ended with the
  // bell character, so the raw output cannot be searched for it.
  term.onBell(() => events.onBell(blockId));
  // Keys pressed where the terminal is only watched reach no one, and answer nothing.
  term.onKey(() => !term.options.disableStdin && events.onKey(blockId));
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown" || !e.ctrlKey || e.altKey) return true;
    const key = e.key.toLowerCase();
    // Ctrl+V: leave it to the web view, whose paste the terminal picks up.
    if (key === "v") return false;
    // Ctrl+C copies when text is selected; otherwise it goes to the program.
    if (key !== "c") return true;
    if (!term.hasSelection()) return !e.shiftKey;
    void navigator.clipboard.writeText(term.getSelection()).catch(() => {});
    term.clearSelection();
    return false;
  });

  entries.set(blockId, created);
  return created;
}

function fitNow(e: Entry): void {
  if (!e.opened || !e.el.isConnected || e.el.clientWidth === 0) return;
  try {
    e.fit.fit();
  } catch {
    // Not measurable yet; the next resize tries again.
  }
}

/**
 * Show a block's terminal inside `container`. Returns how to hide it.
 * `watching`: it is looked at, not typed into (it can still be scrolled and copied from).
 */
export function mountTerminal(blockId: string, container: HTMLElement, watching = false): () => void {
  const e = entry(blockId);
  e.term.options.disableStdin = watching;
  e.term.options.cursorBlink = !watching;
  container.appendChild(e.el);
  if (!e.opened) {
    e.term.open(e.el);
    e.opened = true;
  }
  fitNow(e);
  const observer = new ResizeObserver(() => fitNow(e));
  observer.observe(container);
  if (!watching) e.term.focus();
  return () => {
    observer.disconnect();
    e.el.remove();
  };
}

/**
 * Start the block's program, or re-attach to the one it already runs; either
 * way the view starts clean and the backend fills it.
 */
export async function connectTerminal(blockId: string, resume = false, withoutPrompt = false): Promise<SessionInfo> {
  const e = entry(blockId);
  e.sessionId = null;
  e.term.reset();
  const info = await api.sessionStart(blockId, e.term.cols, e.term.rows, resume, withoutPrompt, (data) => {
    e.term.write(data);
    events.onOutput(blockId);
  });
  e.sessionId = info.id;
  // The view may have been resized while the session was starting.
  api.sessionResize(info.id, e.term.cols, e.term.rows).catch(() => {});
  return info;
}

export function focusTerminal(blockId: string): void {
  entries.get(blockId)?.term.focus();
}

export function disposeTerminal(blockId: string): void {
  const e = entries.get(blockId);
  if (!e) return;
  e.term.dispose();
  e.el.remove();
  entries.delete(blockId);
}

/** The last lines the block's terminal holds, each as the program wrote it (not as the view folded it). */
export function terminalTail(blockId: string, count = 80): string {
  const e = entries.get(blockId);
  if (!e) return "";
  const buffer = e.term.buffer.active;
  let text = "";
  for (let i = Math.max(0, buffer.length - count); i < buffer.length; i += 1) {
    const line = buffer.getLine(i);
    if (!line) continue;
    text += (line.isWrapped || text === "" ? "" : "\n") + line.translateToString(true);
  }
  return text;
}

/** What the block's terminal shows right now, for tests. */
export function terminalText(blockId: string): string {
  const e = entries.get(blockId);
  if (!e) return "";
  const buffer = e.term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i += 1) {
    lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
  }
  return lines.join("\n").trimEnd();
}
