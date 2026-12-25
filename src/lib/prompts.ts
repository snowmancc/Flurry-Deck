/** System prompts: which blocks take one, and what is to be said of one that has changed. */

/** The options by which a command says itself what the system prompt is. */
const OPTIONS = /(^|\s)"?--(append-)?system-prompt(-file)?(?=["\s=]|$)/;

/** Whether the command starts Claude Code. */
function startsClaude(command: string): boolean {
  const first = command.trim().match(/^"([^"]+)"|^(\S+)/);
  const program = (first?.[1] ?? first?.[2] ?? "").split(/[\\/]/).pop() ?? "";
  return program.replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase() === "claude";
}

/**
 * What can be done for a command: "yes", a prompt can be added to it; "own",
 * it brings one itself, which is then the one that counts; "no", it does not
 * start Claude Code.
 */
export function promptFor(command: string): "yes" | "own" | "no" {
  if (!startsClaude(command)) return "no";
  return OPTIONS.test(command) ? "own" : "yes";
}

/** Whether the command itself goes on with an earlier conversation, so that starting it again is not a new one. */
export function goesOn(command: string): boolean {
  return /(^|\s)(-c|-r|--continue|--resume)(?=[\s=]|$)/.test(command);
}

/**
 * What is to be said about the prompt of a running block.
 *
 * An agent holds on to the prompt its conversation began with, until the
 * conversation is compacted; it then takes up the one it was last started
 * with. So: "changed", the program was started with another text than the
 * block's prompt now has; "held", it was started with this one, but the
 * conversation, begun earlier, still goes by another; null, nothing.
 *
 * All three are marks of texts, "" for none; `current` is null when the
 * block's prompt cannot be had, of which the next start speaks.
 */
export function promptNews(current: string | null, startedWith: string, held: string): "changed" | "held" | null {
  if (current === null) return null;
  if (current !== startedWith) return "changed";
  return held === current ? null : "held";
}
