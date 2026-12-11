// Builds what is given to other people: the two installers and a zip that
// needs no installing. Unlike a plain `tauri build`, the paths of this
// computer (which hold the account's name) are kept out of the program.
//
// Usage: npm run release
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const conf = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const name = conf.productName;
const version = conf.version ?? JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

function run(command, args, options = {}) {
  const done = spawnSync(command, args, { cwd: root, stdio: "inherit", shell: true, ...options });
  if (done.status !== 0) process.exit(done.status ?? 1);
}

// Where the compiler would write this computer's folders into the program, it writes these instead.
const remap = [
  [homedir(), "~"],
  [root, "flurry"],
].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
run("npx", ["tauri", "build"], { env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: remap.join("\x1f") } });

// The program is one file with everything in it: the zip is that file under the product's name.
const release = join(root, "src-tauri", "target", "release");
const exe = join(release, "flurry.exe");
const account = homedir().split(/[\\/]/).pop();
if (readFileSync(exe).includes(Buffer.from(`\\${account}\\`)) || readFileSync(exe).includes(Buffer.from(`/${account}/`))) {
  console.error("The program still holds this computer's account name: not packed.");
  process.exit(1);
}
const out = join(release, "bundle", "portable");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, name), { recursive: true });
copyFileSync(exe, join(out, name, `${name}.exe`));
const zip = join(out, `${name}_${version}_x64-portable.zip`);
run("powershell", ["-NoProfile", "-Command", `Compress-Archive -Path '${join(out, name)}' -DestinationPath '${zip}' -Force`]);
rmSync(join(out, name), { recursive: true, force: true });
console.log(`\nPortable: ${zip}`);
