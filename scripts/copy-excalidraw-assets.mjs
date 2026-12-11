// Puts the whiteboard component's fonts where the app serves them from, so
// that drawing never fetches anything from the network.
import { cpSync, existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "@excalidraw", "excalidraw", "dist", "prod", "fonts");
const to = join(root, "public", "excalidraw", "fonts");

if (!existsSync(from)) {
  console.error("copy-excalidraw-assets: fonts not found; run `npm install` first");
  process.exit(1);
}
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
