/**
 * The command an agent prints, as it ends, for going on with the same
 * conversation: `claude --resume <id>` or `codex resume <id>`. Only these
 * exact shapes are taken, since the text comes from whatever a program printed.
 */
const PATTERN = /(?<![\w-])(claude\s+--resume|codex\s+resume)\s+([0-9a-f][0-9a-f-]{7,63})(?![\w-])/gi;

/** The last such command in the text, tidied; null when there is none. */
export function findResume(text: string): string | null {
  let found: string | null = null;
  for (const m of text.matchAll(PATTERN)) {
    const program = m[1].toLowerCase().startsWith("claude") ? "claude --resume" : "codex resume";
    found = `${program} ${m[2].toLowerCase()}`;
  }
  return found;
}
