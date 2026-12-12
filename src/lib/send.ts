/** Giving a picture of a drawing, with a few words, to a program running in a CLI block. */

/** Alt+V as a terminal sends it: what Claude Code takes as "paste the picture on the clipboard". */
export const PASTE_PICTURE = "\x1bv";

/** How long the agent is given to take the picture before the words follow. */
export const AFTER_PICTURE_MS = 400;

/** Enter, as a terminal sends it. */
export const ENTER = "\r";

/**
 * How long after the picture was asked for Enter is pressed for the user: the
 * agent must have taken the picture by then, or the words go without it.
 */
export const BEFORE_ENTER_MS = 1500;

/** The most that is typed for the user. */
export const WORDS_MOST = 2000;

/** Whether what a block runs takes a picture pasted to it: Claude Code, as far as is known. */
export function takesPictures(command: string): boolean {
  const first = command.trim().match(/^"([^"]+)"|^(\S+)/);
  const program = (first?.[1] ?? first?.[2] ?? "").split(/[\\/]/).pop() ?? "";
  return program.replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase() === "claude";
}

/**
 * Words as they are typed into the program's input: on one line and without
 * anything a terminal would act on, so that nothing is sent off for the user.
 */
export function asTyped(words: string): string {
  return words
    .replace(/[\r\n\t]+/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .trim()
    .slice(0, WORDS_MOST);
}

const ENTER_KEY = "flurry.sendEnter";

/** Whether the user last chose to have Enter pressed for them. Off until chosen. */
export function sendsAtOnce(): boolean {
  try {
    return localStorage.getItem(ENTER_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberAtOnce(on: boolean): void {
  try {
    localStorage.setItem(ENTER_KEY, on ? "1" : "0");
  } catch {
    // Not remembered: asked again next time, off.
  }
}

const KEY = "flurry.sendTo.";

/** The block a drawing was last given to. */
export function lastTarget(boardId: string): string | null {
  try {
    return localStorage.getItem(KEY + boardId);
  } catch {
    return null;
  }
}

export function rememberTarget(boardId: string, blockId: string): void {
  try {
    localStorage.setItem(KEY + boardId, blockId);
  } catch {
    // Not remembered: the first in the list is offered next time.
  }
}
