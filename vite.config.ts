import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
const host = process.env.TAURI_DEV_HOST;
// The version the installer carries, so the app shows the same one.
const appVersion: string = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version;

export default defineConfig(() => ({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    // Read by the whiteboard component.
    "process.env.IS_PREACT": JSON.stringify("false"),
  },
  // Keep Rust errors on screen during `tauri dev`.
  clearScreen: false,
  server: {
    // Tauri expects a fixed port; fail if it is taken.
    port: 1430,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1431 } : undefined,
    watch: {
      ignored: ["**/src-tauri/**", "**/e2e/**"],
    },
  },
}));
