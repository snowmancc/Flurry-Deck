// Stand-in for an agent program in the end-to-end tests, so they never use a
// real account. Says where it was started, then answers each line it is given.
//   delay      prints "DELAYED done" after 1.5 s
//   bell       rings the terminal bell after 0.8 s
//   quit       ends with code 3
//   delayquit  ends with code 4 after 1.2 s
//   resume     says how to go on with the conversation, as Claude Code does, and ends
//   raw        from now on says exactly what it is given, key by key, until Ctrl+D
//   hook E {…} runs the hook Flurry gave for event E, as Claude Code would, with these details
//   status {…} runs the status line Flurry gave, as Claude Code would, with these figures, and says what it printed
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
// The settings Flurry adds for Claude Code are taken out of what is shown.
const at = args.indexOf("--settings");
const settings = at >= 0 ? args.splice(at, 2)[1] : null;
// So is the system prompt: it is said on a line of its own what it holds.
const promptAt = args.indexOf("--append-system-prompt-file");
const promptFile = promptAt >= 0 ? args.splice(promptAt, 2)[1] : null;
process.stdout.write(`FAKE-AGENT ready cwd=${process.cwd()} args=${JSON.stringify(args)}${settings ? " hooks=yes" : ""}\n`);
if (promptFile) process.stdout.write(`prompt:${readFileSync(promptFile, "utf8").trim().replace(/\n/g, "/")}\n`);

function runHook(text) {
  const [, event, rest] = /^hook (\w+)\s*(.*)$/.exec(text);
  const hook = JSON.parse(readFileSync(settings, "utf8")).hooks[event]?.[0]?.hooks?.[0];
  if (!hook) return process.stdout.write(`nohook:${event}\n`);
  const details = { hook_event_name: event, session_id: "0a1b2c3d-aaaa-bbbb-cccc-000000000001", ...(rest ? JSON.parse(rest) : {}) };
  const done = spawnSync(hook.command, hook.args, { input: JSON.stringify(details) });
  process.stdout.write(`hooked:${event}:${done.status}:${String(done.stdout).length}\n`);
}

function runStatus(text) {
  const line = JSON.parse(readFileSync(settings, "utf8")).statusLine;
  if (!line) return process.stdout.write("nostatus\n");
  // Claude Code hands the command to a shell; here it is the program alone, quoted or not.
  const done = spawnSync(line.command.replace(/^"(.*)"$/, "$1"), [], { input: text.slice("status ".length) });
  process.stdout.write(`status:${done.status}:${String(done.stdout).trim()}\n`);
}

let line = "";
let raw = false;
process.stdin.on("data", (chunk) => {
  if (raw) {
    if (chunk.toString() === "\x04") {
      raw = false;
      process.stdin.setRawMode(false);
      return process.stdout.write("RAW off\n");
    }
    return process.stdout.write(`bytes:${JSON.stringify(chunk.toString())}\n`);
  }
  for (const ch of chunk.toString()) {
    if (ch !== "\r" && ch !== "\n") {
      line += ch;
      continue;
    }
    const text = line.trim();
    line = "";
    if (text === "quit") process.exit(3);
    else if (text === "raw") {
      raw = true;
      process.stdin.setRawMode(true);
      process.stdout.write("RAW on\n");
      return;
    }
    else if (text.startsWith("hook ") && settings) runHook(text);
    else if (text.startsWith("status ") && settings) runStatus(text);
    else if (text === "resume") {
      process.stdout.write("\nResume this session with:\nclaude --resume 0a1b2c3d-1111-2222-3333-444455556666\n", () => process.exit(0));
    }
    else if (text === "delayquit") setTimeout(() => process.exit(4), 1200);
    else if (text === "delay") setTimeout(() => process.stdout.write("DELAYED done\n"), 1500);
    else if (text === "bell") setTimeout(() => process.stdout.write("\x07"), 800);
    else if (text) process.stdout.write(`got:${text.toUpperCase()}\n`);
  }
});
