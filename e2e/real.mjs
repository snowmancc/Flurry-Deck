// End-to-end test of the real desktop app (Windows): drives the app's WebView2
// over the DevTools protocol, with the real Rust backend and real terminals.
//
// Usage: `cargo build --manifest-path src-tauri/Cargo.toml`, then `npm run e2e`.
// The script starts the UI's dev server itself if it is not running.
// Settings live in e2e/tmp and the "agent" is e2e/fake-agent.mjs, so your own
// setup and accounts are not touched.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const exe = join(root, "src-tauri", "target", "debug", "flurry.exe");
const tmp = join(here, "tmp");
const shots = join(here, "screenshots");
const configDir = join(tmp, "config");
const projA = join(tmp, "proj-a");
const projB = join(tmp, "proj b");
const gone = join(tmp, "gone");
const filesDir = join(tmp, "files");
const scratchDir = join(tmp, "scratch");
const boardDir = join(tmp, "boards");
// A repository for the changes block, and a folder in none.
const repoDir = join(tmp, "repo");
const gameDir = join(repoDir, "game");
const plainDir = join(tmp, "plain");
// Git looks no higher than e2e/tmp: that is inside Flurry's own repository,
// whose changes must never be what a test sees. Nor are this computer's or
// this user's git settings read.
const gitConfig = join(tmp, "gitconfig");
const gitEnv = { GIT_CEILING_DIRECTORIES: tmp, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1" };
function git(...args) {
  const done = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false", ...args], {
    cwd: repoDir,
    env: { ...process.env, ...gitEnv },
    encoding: "utf8",
  });
  if (done.status !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr}`);
  return done.stdout;
}
const scene = (elements) => JSON.stringify({ type: "excalidraw", version: 2, source: "test", elements, appState: {}, files: {} });
const shape = (id, type, x) => ({ id, type, x, y: 100, width: 120, height: 80 });
const fakeAgent = join(here, "fake-agent.mjs");
const PORT = 9343;
const UI = "http://localhost:1430";

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n      ${detail}`}`);
  if (!ok) failures += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 10000) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      if (await fn()) return true;
    } catch {
      // keep trying
    }
    if (Date.now() > end) return false;
    await sleep(100);
  }
}

// --- fixtures ---------------------------------------------------------------
rmSync(tmp, { recursive: true, force: true });
for (const dir of [configDir, projA, projB, gone, shots]) mkdirSync(dir, { recursive: true });
// What the directory block is pointed at.
for (const dir of ["docs/deep", "img", "src", "empty"]) mkdirSync(join(filesDir, dir), { recursive: true });
mkdirSync(scratchDir, { recursive: true });
mkdirSync(boardDir, { recursive: true });
writeFileSync(join(boardDir, "existing.excalidraw"), scene([shape("d1", "diamond", 100)]));
writeFileSync(join(boardDir, "broken.excalidraw"), "this is not a drawing");
writeFileSync(gitConfig, "");
mkdirSync(gameDir, { recursive: true });
mkdirSync(plainDir, { recursive: true });
writeFileSync(join(gameDir, "player.gd"), "extends Node\nvar speed = 100\n");
writeFileSync(join(gameDir, "README.md"), "# game\n");
writeFileSync(join(gameDir, "settings.json"), "{}\n");
writeFileSync(join(repoDir, "top.txt"), "outside the block's folder\n");
git("init", "-q");
git("add", "-A");
git("commit", "-q", "-m", "first");
writeFileSync(
  join(filesDir, "README.md"),
  "# 專案說明\n\n- [x] done\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n![logo](img/logo.png)\n\n![far](https://example.invalid/far.png)\n\n[notes](docs/notes.txt)\n\n<script>window.__pwned = 1</script>\n\n<img src=x onerror=\"window.__pwned = 2\">\n",
);
writeFileSync(join(filesDir, "docs", "notes.txt"), "plain notes\n");
writeFileSync(join(filesDir, "docs", "deep", "inner.txt"), "inner\n");
writeFileSync(join(filesDir, "src", "main.ts"), "export const x = 1;\n");
writeFileSync(join(filesDir, ".env"), "SECRET=1\n");
writeFileSync(join(filesDir, "data.bin"), Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x02]));
writeFileSync(
  join(filesDir, "img", "logo.png"),
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"),
);

// The whiteboard's fonts are served by the UI, not fetched from the network.
spawnSync(process.execPath, [join(root, "scripts", "copy-excalidraw-assets.mjs")], { stdio: "inherit" });

// --- the UI's dev server ----------------------------------------------------
let vite = null;
const uiUp = () => fetch(UI).then((r) => r.ok).catch(() => false);
if (!(await uiUp())) {
  vite = spawn(process.execPath, [join(root, "node_modules", "vite", "bin", "vite.js")], { cwd: root, stdio: "ignore" });
  if (!(await until(uiUp, 30000))) throw new Error("the UI dev server did not start");
}

// --- the app ----------------------------------------------------------------
// A stand-in named `claude`, found before any real one: going on with a
// conversation is tested without an agent or an account.
const binDir = join(tmp, "bin");
const clipboardFile = join(tmp, "clipboard.bin");
mkdirSync(binDir, { recursive: true });
writeFileSync(join(binDir, "claude.cmd"), `@"${process.execPath}" "${fakeAgent}" %*\r\n`);
const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";

const env = {
  ...process.env,
  [pathKey]: `${binDir};${process.env[pathKey] ?? ""}`,
  FLURRY_CONFIG_DIR: configDir,
  // What stands for the clipboard when a screenshot is asked for.
  FLURRY_TEST_CLIPBOARD: clipboardFile,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  // The web view's own profile, so a Flurry that is already open is not disturbed.
  WEBVIEW2_USER_DATA_FOLDER: join(tmp, "webview"),
  ...gitEnv,
};

// When the tests are themselves run from a terminal inside Flurry, what that
// Flurry told its programs is not passed on: the app under test would take
// itself for a hook of the other and end at once.
for (const key of Object.keys(env)) if (/^FLURRY_(HOOK_DIR|BLOCK_ID|SESSION_ID)$/i.test(key)) delete env[key];

let app = null;
let browser = null;
let page = null;
async function startApp() {
  app = spawn(exe, [], { env, stdio: "ignore" });
  const ok = await until(async () => {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    return true;
  }, 45000);
  if (!ok) throw new Error("could not connect to the app's WebView");
  page = null;
  await until(() => {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes("localhost:1430"));
    return Boolean(page);
  }, 15000);
  if (!page) throw new Error("app window did not load the UI");
  await page.waitForSelector(".app", { timeout: 15000 });
  // Flurry itself must not reach out to the network.
  page.on("request", (r) => {
    if (!/^(http:\/\/localhost:1430|http:\/\/ipc\.localhost|ipc:|blob:|data:|http:\/\/tauri\.localhost)/.test(r.url())) outside.push(r.url());
  });
}
const outside = [];
const exited = () => app === null || app.exitCode !== null;
async function stopApp() {
  await browser?.close().catch(() => {});
  browser = null;
  if (app && app.exitCode === null) {
    const done = new Promise((r) => app.once("exit", r));
    app.kill();
    await done;
  }
  app = null;
  await sleep(600);
}
/** Ask the window to close, the way its close button does. */
const requestClose = () => spawnSync("taskkill", ["/PID", String(app.pid)], { stdio: "ignore" });

const invoke = (cmd, args) => page.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args ?? {}]);
const config = async () => (await invoke("get_startup")).config;
const workspace = async () => {
  const c = await config();
  return c.workspaces.find((w) => w.id === c.activeWorkspaceId);
};
const blocks = async () => (await workspace()).projects.flatMap((p) => p.blocks);
const blockId = async (name) => (await blocks()).find((b) => b.name === name)?.id;
const blockOf = async (id) => (await blocks()).find((b) => b.id === id);
const layout = async () => (await workspace()).projects.map((p) => `${p.name}:${p.blocks.map((b) => b.name).join(",")}`).join(" | ");
const termText = (id) => page.evaluate((i) => window.__flurryTerminalText(i), id);
const shows = (id, text, timeout = 15000) => until(async () => (await termText(id)).includes(text), timeout);
const rowState = async (id) => {
  const cls = (await page.getAttribute(`.block-row[data-id="${id}"]`, "class")) ?? "";
  return /state-(\w+)/.exec(cls)?.[1] ?? "";
};
const hasState = (id, state, timeout = 8000) => until(async () => (await rowState(id)) === state, timeout);
const row = (id) => page.locator(`.block-row[data-id="${id}"]`);
const openBlock = (id) => row(id).locator(".block-main").click();
const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
const modal = () => page.locator(".modal");
const pickTheme = async (label) => {
  await page.locator(".theme-button").click();
  await page.locator(`.menu button:has-text("${label}")`).click();
};
const themeNow = () => page.evaluate(() => document.documentElement.dataset.theme);
const appears = (locator, timeout = 5000) => until(() => locator.isVisible(), timeout);
const noModal = () => until(async () => (await modal().count()) === 0, 4000);
async function typeLine(text) {
  await page.locator(".terminal-view").click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}
async function answerName(name) {
  await modal().locator("input").fill(name);
  await modal().locator('button[type="submit"]').click();
  await noModal();
}
async function fillBlock({ cwd, name, command }) {
  if (cwd !== undefined) await modal().locator('input[placeholder^="例如 C:"]').fill(cwd);
  if (name !== undefined) await modal().locator("label.field:has-text('名稱') input").fill(name);
  if (command !== undefined) await modal().locator("#block-command").fill(command);
}
async function addBlock(projectName, fields) {
  await page.locator(`.project-head:has-text("${projectName}")`).hover();
  await page.locator(`button[aria-label="在「${projectName}」新增工作區塊"]`).click();
  await fillBlock(fields);
  await modal().locator('button[type="submit"]').click();
}
const fileRow = (name) => page.locator(`.file-row:has(.file-name:text-is("${name}"))`);
const treeNames = async () => (await page.locator(".file-row .file-name").allTextContents()).join(",");
const treeIs = (names, timeout = 6000) => until(async () => (await treeNames()) === names, timeout);
const previewIs = (name, timeout = 5000) => until(async () => (await page.textContent(".preview-name")) === name, timeout);
const codeShows = (text, timeout = 5000) => until(async () => (await page.textContent(".code-text")).includes(text), timeout);
const menuItem = (label) => page.locator(`.menu button:has-text("${label}")`);
/** The kind of error a backend call is refused with; "" when it is not refused. */
const fails = (cmd, args) =>
  page.evaluate(
    ([c, a]) =>
      window.__TAURI_INTERNALS__.invoke(c, a).then(
        () => "",
        (e) => e?.kind ?? String(e),
      ),
    [cmd, args],
  );
/** Nothing starts by itself: ask for the block on screen to be started. */
const startShown = () => page.locator(".placeholder button:has-text('啟動')").click();
const notStarted = () => appears(page.locator(".placeholder:has-text('尚未啟動')"));
const center = async (locator) => {
  const b = await locator.boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, top: b.y, bottom: b.y + b.height };
};
async function drag(from, toX, toY) {
  const start = await center(from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 4, start.y + 10, { steps: 3 });
  await page.mouse.move(toX, toY, { steps: 8 });
  await sleep(80);
  await page.mouse.up();
  await sleep(250);
}

try {
  // === First start: nothing yet ============================================
  await startApp();
  check("first start shows the welcome", await appears(page.locator("text=歡迎使用 Flurry")));
  check("no settings file is written before anything is made", !existsSync(join(configDir, "flurry.json")));
  await shot("01-welcome");

  await page.click('.placeholder button:has-text("建立 workspace")');
  await modal().locator("input").fill("   ");
  check("a blank name cannot be submitted", await modal().locator('button[type="submit"]').isDisabled());
  await answerName("Second Space");
  check("the new workspace is the one shown", await until(async () => (await page.textContent(".workspace-name")) === "Second Space", 5000));

  await page.click('.placeholder button:has-text("新增專案區塊")');
  await answerName("遊戲開發");
  // Further projects come from the menu of the list's empty part.
  check("the list has no buttons of its own for adding", (await page.locator(".tree button:has-text('新增')").count()) === 0);
  const box = await page.locator(".tree").boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 40, { button: "right" });
  await page.locator(".menu button:has-text('新增專案區塊')").click();
  await answerName("工具");
  check("projects are listed in order", await until(async () => (await layout()) === "遊戲開發: | 工具:", 5000));

  // === A CLI block that runs a command ====================================
  await addBlock("遊戲開發", { cwd: join(tmp, "nope") });
  check(
    "the name is suggested from the folder",
    (await modal().locator("label.field:has-text('名稱') input").inputValue()) === "nope",
  );
  await modal().locator('button[type="submit"]').click();
  check("a folder that is not there is refused", await appears(modal().locator(".form-error:has-text('找不到資料夾')")));
  await fillBlock({ cwd: projA, name: "agent", command: `node "${fakeAgent}" --flag "two words"` });
  await shot("02-new-block");
  await modal().locator('button[type="submit"]').click();
  await noModal();
  const agent = await blockId("agent");
  check("the block was created and is shown", Boolean(agent) && (await workspace()).activeBlockId === agent);
  check("a new block starts its command at once", await shows(agent, "FAKE-AGENT ready"));
  const banner = await termText(agent);
  check("it runs in the block's folder", banner.replace(/\s/g, "").includes(`cwd=${projA}`.replace(/\s/g, "")), banner);
  check("quoted words reach it as one argument", banner.includes('["--flag","two words"]'), banner);
  await typeLine("hello");
  check("typing reaches the program", await shows(agent, "got:HELLO"));
  check("the row shows it running or working", ["running", "working"].includes(await rowState(agent)));
  await shot("03-agent-running");

  // === The look ============================================================
  check("Flurry starts dark", (await themeNow()) === "dark");
  await pickTheme("淺色");
  check("the light look can be picked", (await themeNow()) === "light");
  check("the terminal follows it", await page.evaluate(() => getComputedStyle(document.querySelector(".xterm-viewport")).backgroundColor !== "rgb(14, 18, 24)"));
  await shot("03b-light-terminal");
  await pickTheme("深色");
  check("and the dark one again", (await themeNow()) === "dark");

  // === A second block with no command: the command line ===================
  await addBlock("遊戲開發", { cwd: projB, name: "shell", command: "" });
  await noModal();
  const shell = await blockId("shell");
  check("the command line opens", await until(async () => (await termText(shell)).length > 0, 20000));
  await typeLine('Write-Output ("where=" + (Get-Location).Path + "=end")');
  check("it starts in a folder whose name has a space", await shows(shell, `where=${projB}=end`), await termText(shell));
  check("only blocks that were started have sessions", (await invoke("session_list")).length === 2);

  // === Switching keeps everything =========================================
  await openBlock(agent);
  check("the first block still has its output", (await termText(agent)).includes("got:HELLO"));
  await typeLine("again");
  check("and still takes input", await shows(agent, "got:AGAIN"));
  check("the block on screen is not marked", await hasState(agent, "running", 6000));

  // === News from a block that is not on screen ============================
  await typeLine("delay");
  await openBlock(shell);
  const waited = Date.now();
  check("a hidden block is marked once its output goes quiet", await hasState(agent, "unread", 9000));
  const took = Date.now() - waited;
  check("but not before it has been quiet for a while", took > 3000, `after ${took} ms`);
  await shot("04-unread");
  await openBlock(agent);
  check("looking at it clears the mark", await hasState(agent, "running", 3000));
  check("the output that arrived meanwhile is there", (await termText(agent)).includes("DELAYED done"));

  await typeLine("bell");
  await openBlock(shell);
  check("a bell marks a hidden block at once", await hasState(agent, "unread", 2200));
  await openBlock(agent);
  await hasState(agent, "running", 5000);

  // === The program ends ====================================================
  await typeLine("quit");
  check("the end and its code are shown", await until(() => page.locator(".banner:has-text('程式已結束（代碼 3）')").isVisible()));
  check("the row shows it ended", await hasState(agent, "ended"));
  await sleep(1500);
  check("it is not started again by itself", (await rowState(agent)) === "ended");
  await shot("05-ended");
  await page.locator(".banner button:has-text('重新啟動')").click();
  check("restarting runs the command again", await until(async () => (await rowState(agent)) !== "ended" && (await termText(agent)).includes("FAKE-AGENT ready")));

  // === Going on with the last conversation =================================
  const resumeId = "0a1b2c3d-1111-2222-3333-444455556666";
  check("a program that said nothing about going on leaves no such button", (await page.locator("button:has-text('接續上次對話')").count()) === 0);
  await typeLine("resume");
  const goOn = page.locator(".banner button:has-text('接續上次對話')");
  check("an agent that says how to go on is offered again", await appears(goOn, 6000));
  check("what it said is kept with the block", (await blockOf(agent)).resume === `claude --resume ${resumeId}`);
  check("anything else is refused as such a command", (await fails("block_set_resume", { id: agent, resume: "powershell -c calc" })) === "invalid");
  await shot("05b-resume");
  await goOn.click();
  check("going on runs exactly that", await until(async () => (await termText(agent)).replace(/\s/g, "").includes(`args=["--resume","${resumeId}"]`), 15000), await termText(agent));
  await typeLine("quit");
  await until(() => page.locator(".banner:has-text('程式已結束（代碼 3）')").isVisible());
  check("an end that says nothing keeps the last one", (await blockOf(agent)).resume === `claude --resume ${resumeId}`);
  await page.locator(".banner button:has-text('重新啟動')").click();
  check("and starting afresh is still there", await until(async () => (await termText(agent)).replace(/\s/g, "").includes('args=["--flag","twowords"]'), 15000));

  await typeLine("delayquit");
  await openBlock(shell);
  check("a hidden block is marked when its program ends", await hasState(agent, "unread", 6000));
  await openBlock(agent);
  check("and shows how it ended", await until(() => page.locator(".banner:has-text('代碼 4')").isVisible(), 4000));
  await page.locator(".banner button:has-text('重新啟動')").click();
  await shows(agent, "FAKE-AGENT ready");

  // === Ending a running program asks first ================================
  await openBlock(shell);
  await page.locator(".block-header button:has-text('結束')").click();
  check("ending asks first", await appears(modal().locator("text=正在執行的程式會被結束")));
  await modal().locator("button:has-text('取消')").click();
  await noModal();
  check("cancelling leaves it running", (await invoke("session_list")).filter((s) => s.running).length === 2);
  await page.locator(".block-header button:has-text('結束')").click();
  await modal().locator("button.danger").click();
  check("confirming ends it", await hasState(shell, "ended"));
  await page.locator(".block-header button:has-text('啟動')").click();
  check("a finished block starts again without a question", await hasState(shell, "running", 15000) || (await rowState(shell)) === "working");

  // === Changing a block's settings ========================================
  await openBlock(agent);
  await page.locator(".block-header button:has-text('設定')").click();
  await fillBlock({ name: "agent-1", command: `node "${fakeAgent}" changed` });
  check("a change to a running block is announced", await appears(modal().locator(".notice")));
  await modal().locator('button[type="submit"]').click();
  await noModal();
  check("the new name is shown", await until(async () => (await row(agent).locator(".block-name").textContent()) === "agent-1", 5000));
  check("the running program is said to be out of date", await appears(page.locator(".banner:has-text('重新啟動後才會生效')")));
  await page.locator(".banner button:has-text('重新啟動')").click();
  await modal().locator("button.danger").click();
  check("after restarting it runs the new command", await shows(agent, 'args=["changed"]'));

  // === Reordering ==========================================================
  await addBlock("工具", { cwd: projA, name: "extra", command: `node "${fakeAgent}"` });
  await noModal();
  const extra = await blockId("extra");
  await shows(extra, "FAKE-AGENT ready");
  check("starting layout", (await layout()) === "遊戲開發:agent-1,shell | 工具:extra", await layout());

  let target = await center(row(agent));
  await drag(row(shell), target.x, target.top + 4);
  check("a block is dragged above another", (await layout()) === "遊戲開發:shell,agent-1 | 工具:extra", await layout());
  check("the drag did not select or restart anything", (await workspace()).activeBlockId === extra);

  target = await center(row(extra));
  await drag(row(agent), target.x, target.bottom - 3);
  check("a block is dragged into another project", (await layout()) === "遊戲開發:shell | 工具:extra,agent-1", await layout());
  check("its program kept running through the move", (await invoke("session_list")).some((s) => s.blockId === agent && s.running));

  target = await center(page.locator('.project-head:has-text("遊戲開發")'));
  await drag(row(extra), target.x, target.y);
  check("dropped on a project's heading it becomes the first", (await layout()) === "遊戲開發:extra,shell | 工具:agent-1", await layout());

  target = await center(page.locator('.project-head:has-text("遊戲開發")'));
  await drag(page.locator('.project-head:has-text("工具") .project-toggle'), target.x, target.top + 2);
  check("a project is dragged above another", (await layout()) === "工具:agent-1 | 遊戲開發:extra,shell", await layout());
  check("the dragged project was not collapsed by it", (await workspace()).projects.every((p) => !p.collapsed));
  await shot("06-reordered");

  // === Projects: collapse, rename, menu ===================================
  await openBlock(agent);
  await typeLine("delay");
  await openBlock(extra);
  await page.locator('.project-head:has-text("工具") .project-toggle').click();
  check("a collapsed project hides its blocks", await until(async () => (await row(agent).count()) === 0, 4000));
  check(
    "and shows that one of them has news",
    await until(() => page.locator('.project-head:has-text("工具") .dot-unread').isVisible(), 9000),
  );
  await page.locator('.project-head:has-text("工具") .project-toggle').click();
  check("opened again, the block is still marked", (await rowState(agent)) === "unread");

  await page.locator('.project-head:has-text("工具")').click({ button: "right" });
  await page.locator(".menu button:has-text('重新命名')").click();
  await answerName("Tools");
  check("a project is renamed from its menu", await until(async () => (await layout()).startsWith("Tools:agent-1"), 5000), await layout());

  // === A second workspace ==================================================
  await page.click(".workspace-switcher");
  await shot("07-workspace-menu");
  await page.locator(".menu button:has-text('新增 workspace')").click();
  await answerName("Second");
  check("the new workspace is empty and shown", await until(async () => (await page.textContent(".workspace-name")) === "Second" && (await layout()) === "", 5000));
  check("the other workspace's programs keep running", (await invoke("session_list")).filter((s) => s.running).length === 3);
  check("the switcher shows there is news elsewhere", await appears(page.locator(".workspace-switcher .dot-unread")));
  await page.click(".workspace-switcher");
  check("the menu says which workspace has it", await appears(page.locator(".menu button:has-text('Second Space'):has-text('有新動靜')")));
  check("choosing a workspace is kept apart from changing the one chosen", (await page.locator(".menu .menu-separator").count()) === 2 && (await page.locator(".menu .menu-heading").allTextContents()).join("|").startsWith("切換 workspace|目前："));
  check("the one in force is marked", (await page.locator('.menu button[aria-checked="true"]').count()) === 1);
  await shot("08b-workspace-menu");
  await page.locator(".menu button:has-text('Second Space')").click();
  check("switching back returns to the block last shown", await until(async () => (await workspace()).activeBlockId === extra, 5000));
  check("and its terminal is as it was", (await termText(extra)).includes("FAKE-AGENT ready"));

  // === A directory block ===================================================
  const sessionsBefore = (await invoke("session_list")).length;
  await page.locator('.project-head:has-text("Tools")').hover();
  await page.locator('button[aria-label="在「Tools」新增工作區塊"]').click();
  await modal().locator('.kind-option:has-text("目錄")').click();
  check("a directory block has no start command", (await modal().locator("#block-command").count()) === 0);
  check("and asks for a folder", await appears(modal().locator("label.field:has-text('資料夾')")));
  await fillBlock({ cwd: filesDir });
  check("its name is suggested from the folder too", (await modal().locator("label.field:has-text('名稱') input").inputValue()) === "files");
  await modal().locator('button[type="submit"]').click();
  await noModal();
  const files = await blockId("files");
  const filesBlock = (await blocks()).find((b) => b.id === files);
  check("the directory block was created and is shown", filesBlock?.kind === "directory" && filesBlock.command === "" && (await workspace()).activeBlockId === files);
  check("folders come first, and nothing is hidden", await treeIs("docs,empty,img,src,.env,data.bin,README.md"), await treeNames());
  check("it has no program and no state mark", (await rowState(files)) === "none" && (await row(files).locator(".block-state").count()) === 0);
  check("and starts no session", (await invoke("session_list")).length === sessionsBefore);

  await fileRow("README.md").click();
  check("Markdown is shown as it reads", await until(async () => (await page.textContent(".markdown h1")) === "專案說明", 6000));
  check("with tables and task lists", (await page.locator(".markdown table td").count()) === 2 && (await page.locator(".markdown input[type=checkbox]").count()) === 1);
  check(
    "a picture beside the document is shown",
    await until(() => page.evaluate(() => [...document.querySelectorAll(".markdown img")].some((i) => i.naturalWidth === 1)), 6000),
  );
  check("a picture from the web is not fetched", await appears(page.locator(".markdown .image-missing:has-text('far')")));
  check(
    "what a document carries is not run",
    (await page.evaluate(() => window.__pwned)) === undefined && (await page.locator(".markdown script, .markdown [onerror]").count()) === 0,
  );
  await shot("12-directory-markdown");
  await page.locator(".preview-header button:has-text('顯示原始文字')").click();
  check("it can be shown as it is written", await codeShows("# 專案說明"));
  await page.locator(".preview-header button:has-text('顯示排版')").click();

  await page.locator(".markdown a:has-text('notes')").click();
  check("a link to a file of the folder goes to that file", (await previewIs("notes.txt")) && (await codeShows("plain notes")));
  check("and opens the folders on the way", await treeIs("docs,deep,notes.txt,empty,img,src,.env,data.bin,README.md"), await treeNames());
  check("the app itself did not go anywhere", page.url().includes("localhost:1430"));

  await fileRow("src").click();
  await until(() => fileRow("main.ts").isVisible(), 5000);
  await fileRow("main.ts").click();
  check("a text file is shown as text", (await previewIs("main.ts")) && (await codeShows("export const x = 1;")));
  await shot("13-directory-code");
  await fileRow("img").click();
  await until(() => fileRow("logo.png").isVisible(), 5000);
  await fileRow("logo.png").click();
  check("a picture is shown with its size", await until(() => page.locator(".preview-facts:has-text('1 × 1')").isVisible(), 6000));
  await fileRow("data.bin").click();
  check("a file that is not text says so", await appears(page.locator(".preview .placeholder:has-text('這種檔案無法預覽')")));
  await fileRow("empty").click();
  check("an empty folder says so", await appears(page.locator(".tree-note:has-text('空的')")));
  await fileRow("empty").click();
  await fileRow("img").click();
  await fileRow("docs").click();
  check("folders close again", await treeIs("docs,empty,img,src,main.ts,.env,data.bin,README.md"), await treeNames());

  // Making, renaming, moving, deleting.
  await fileRow("src").click({ button: "right" });
  await menuItem("新增檔案").click();
  await answerName("flurry-e2e.ts");
  check("a new file is made in the folder that was asked", await until(() => existsSync(join(filesDir, "src", "flurry-e2e.ts")), 5000));
  check("and is listed and chosen", (await treeIs("docs,empty,img,src,flurry-e2e.ts,main.ts,.env,data.bin,README.md")) && (await previewIs("flurry-e2e.ts")), await treeNames());
  await fileRow("src").click({ button: "right" });
  await menuItem("新增檔案").click();
  await answerName("main.ts");
  check("an existing file is never replaced", await appears(page.locator(".toast:has-text('已經存在')")));
  check("and keeps its contents", readFileSync(join(filesDir, "src", "main.ts"), "utf8") === "export const x = 1;\n");
  await page.locator(".toast button").click();

  const treeBox = await page.locator(".file-tree").boundingBox();
  await page.mouse.click(treeBox.x + treeBox.width / 2, treeBox.y + treeBox.height - 30, { button: "right" });
  await menuItem("新增資料夾").click();
  await answerName("assets");
  check("a new folder is made in the block's folder", await until(() => existsSync(join(filesDir, "assets")), 5000));
  await treeIs("assets,docs,empty,img,src,flurry-e2e.ts,main.ts,.env,data.bin,README.md");

  await fileRow("flurry-e2e.ts").click({ button: "right" });
  await menuItem("重新命名").click();
  const picked = await modal().locator("input").evaluate((i) => i.value.slice(i.selectionStart, i.selectionEnd));
  check("renaming starts with the name without its extension selected", picked === "flurry-e2e", picked);
  await answerName("flurry-e2e-刪除測試.ts");
  check(
    "a file is renamed",
    (await until(() => existsSync(join(filesDir, "src", "flurry-e2e-刪除測試.ts")), 5000)) && !existsSync(join(filesDir, "src", "flurry-e2e.ts")),
  );
  check("and stays the chosen one", await previewIs("flurry-e2e-刪除測試.ts"));

  target = await center(fileRow("assets"));
  await drag(fileRow("flurry-e2e-刪除測試.ts"), target.x, target.y);
  check(
    "a file is dragged into another folder",
    (await until(() => existsSync(join(filesDir, "assets", "flurry-e2e-刪除測試.ts")), 5000)) && !existsSync(join(filesDir, "src", "flurry-e2e-刪除測試.ts")),
  );
  check("which opens to show it", await treeIs("assets,flurry-e2e-刪除測試.ts,docs,empty,img,src,main.ts,.env,data.bin,README.md"), await treeNames());
  target = await center(fileRow("src"));
  await drag(fileRow("src"), target.x, target.y + 60);
  check("dropping a folder where it already is moves nothing", existsSync(join(filesDir, "src", "main.ts")));

  // Other programs' changes are followed.
  writeFileSync(join(filesDir, "external.txt"), "first\n");
  check("a file made by another program appears", await until(() => fileRow("external.txt").isVisible(), 8000));
  await fileRow("external.txt").click();
  await codeShows("first");
  await sleep(600);
  writeFileSync(join(filesDir, "external.txt"), "second version\n");
  check("a change to the file on screen is shown", await codeShows("second version", 8000));
  rmSync(join(filesDir, "external.txt"));
  check("a file removed by another program leaves", await until(async () => (await fileRow("external.txt").count()) === 0, 8000));
  check("and is no longer previewed", await appears(page.locator(".preview .placeholder:has-text('從左邊選一個檔案')")));

  await fileRow("flurry-e2e-刪除測試.ts").click({ button: "right" });
  await menuItem("刪除").click();
  check("deleting asks first and says where it goes", await appears(modal().locator("text=移到資源回收筒嗎")));
  await modal().locator("button:has-text('取消')").click();
  await noModal();
  check("cancelling keeps the file", existsSync(join(filesDir, "assets", "flurry-e2e-刪除測試.ts")));
  await fileRow("flurry-e2e-刪除測試.ts").click({ button: "right" });
  await menuItem("刪除").click();
  await modal().locator("button.danger").click();
  check("confirming removes it", await until(() => !existsSync(join(filesDir, "assets", "flurry-e2e-刪除測試.ts")), 8000));
  check("and it leaves the tree", await treeIs("assets,docs,empty,img,src,main.ts,.env,data.bin,README.md"), await treeNames());

  // Nothing outside the block's folder can be reached.
  check("a folder outside the block's is refused", (await fails("dir_list", { blockId: files, path: tmp })) === "forbidden");
  check("so is a file outside it", (await fails("file_preview", { blockId: files, path: join(configDir, "flurry.json") })) === "forbidden");
  check("and making one outside it", (await fails("file_create", { blockId: files, dir: tmp, name: "x.txt" })) === "forbidden" && !existsSync(join(tmp, "x.txt")));
  check("a terminal block has no files to list", (await fails("dir_list", { blockId: agent, path: projA })) === "invalid");
  check("a directory block cannot be started as a terminal", (await fails("session_start", { blockId: files, cols: 80, rows: 24, onOutput: null })) !== "");
  check("only web and mail links are opened", (await fails("link_open", { url: "file:///C:/Windows/notepad.exe" })) === "invalid");

  // Leaving and coming back keeps the place.
  await fileRow("main.ts").click();
  await previewIs("main.ts");
  await openBlock(extra);
  await openBlock(files);
  check("coming back shows the same folders and file", (await previewIs("main.ts")) && (await treeIs("assets,docs,empty,img,src,main.ts,.env,data.bin,README.md")), await treeNames());

  // A folder that goes away.
  await page.locator('.project-head:has-text("Tools")').hover();
  await page.locator('button[aria-label="在「Tools」新增工作區塊"]').click();
  await modal().locator('.kind-option:has-text("目錄")').click();
  await fillBlock({ cwd: scratchDir, name: "scratch" });
  await modal().locator('button[type="submit"]').click();
  await noModal();
  const scratch = await blockId("scratch");
  check("an empty folder is shown as empty", await appears(page.locator(".tree-note:has-text('這個資料夾是空的')")));
  rmSync(scratchDir, { recursive: true, force: true });
  await page.locator(".block-header button:has-text('重新整理')").click();
  check("a block whose folder is gone says so", await appears(page.locator(".placeholder:has-text('無法顯示這個資料夾')")));
  await shot("14-directory-missing");
  mkdirSync(scratchDir, { recursive: true });
  writeFileSync(join(scratchDir, "back.txt"), "back\n");
  await page.locator(".placeholder button:has-text('重試')").click();
  check("once the folder is back, retrying shows it", await until(() => fileRow("back.txt").isVisible(), 6000));
  await row(scratch).click({ button: "right" });
  check("its menu has nothing about programs", (await menuItem("啟動").count()) === 0 && (await menuItem("結束程式").count()) === 0);
  await menuItem("刪除").click();
  await modal().locator("button.danger").click();
  await noModal();
  check("deleting the block leaves its folder alone", (await blockId("scratch")) === undefined && existsSync(join(scratchDir, "back.txt")));
  await openBlock(extra);

  // === A whiteboard block ===================================================
  const addBoard = async (name, file) => {
    await page.locator('.project-head:has-text("Tools")').hover();
    await page.locator('button[aria-label="在「Tools」新增工作區塊"]').click();
    await modal().locator('.kind-option:has-text("白板")').click();
    await fillBlock({ cwd: boardDir, name });
    if (file !== undefined) await modal().locator("#block-file").fill(file);
  };
  const boardFile = (name) => join(boardDir, name);
  const boardText = (name) => readFileSync(boardFile(name), "utf8");
  const boardHas = (name, text, timeout = 8000) => until(() => boardText(name).includes(text), timeout);
  const canvasUp = () => until(() => page.locator(".whiteboard .excalidraw canvas").first().isVisible(), 30000);
  /** Draw a shape with the tool that `key` picks, at an offset from the middle of the board. */
  const draw = async (key, dx) => {
    const b = await page.locator(".whiteboard").boundingBox();
    const x = b.x + b.width / 2 + dx;
    const y = b.y + b.height / 2;
    await page.mouse.click(x - 40, y + 150);
    await page.keyboard.press(key);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 90, y + 60, { steps: 6 });
    await page.mouse.up();
  };
  const saved = () => until(() => page.locator(".status-chip:has-text('已儲存')").isVisible(), 8000);

  await addBoard("ideas");
  check("a whiteboard has no start command", (await modal().locator("#block-command").count()) === 0);
  check("its file name is suggested from its name", (await modal().locator("#block-file").inputValue()) === "ideas.excalidraw");
  await modal().locator('button[type="submit"]').click();
  await noModal();
  const ideas = await blockId("ideas");
  const ideasBlock = (await blocks()).find((b) => b.id === ideas);
  check("the whiteboard block was created", ideasBlock?.kind === "whiteboard" && ideasBlock.file === "ideas.excalidraw" && ideasBlock.command === "");
  check("its file is made as an empty drawing", existsSync(boardFile("ideas.excalidraw")) && JSON.parse(boardText("ideas.excalidraw")).elements.length === 0);
  check("the drawing surface is shown", await canvasUp());
  check("it has no program and no state mark", (await rowState(ideas)) === "none" && (await invoke("session_list")).length === sessionsBefore);
  const untouched = boardText("ideas.excalidraw");
  await sleep(1500);
  check("looking at a drawing does not rewrite its file", boardText("ideas.excalidraw") === untouched);

  await draw("r", -150);
  check("what is drawn is saved to the file by itself", await boardHas("ideas.excalidraw", '"rectangle"'));
  check("and the block says it is saved", await saved());
  check("no temporary file is left beside it", !readdirSync(boardDir).some((f) => f.includes("tmp")));
  await shot("15-whiteboard");
  check("the whiteboard is dark like Flurry", (await page.locator(".excalidraw.theme--dark").count()) === 1);
  await pickTheme("淺色");
  check("and light when Flurry is", await until(async () => (await page.locator(".excalidraw.theme--dark").count()) === 0, 3000));
  await sleep(1200);
  check("changing the look does not change the file", await saved());
  await shot("15b-light-whiteboard");
  await pickTheme("深色");

  // Another program changes the file while nothing here is unsaved: it is followed.
  await sleep(300);
  writeFileSync(boardFile("ideas.excalidraw"), scene([shape("e1", "ellipse", 400)]));
  await sleep(5000);
  await draw("r", 60);
  check(
    "another program's version is taken up when nothing here is unsaved",
    (await boardHas("ideas.excalidraw", '"rectangle"')) && boardText("ideas.excalidraw").includes('"ellipse"'),
    boardText("ideas.excalidraw").slice(0, 300),
  );
  await saved();

  // Another program changes the file while there is an unsaved change here: the user chooses.
  await draw("d", -260);
  writeFileSync(boardFile("ideas.excalidraw"), scene([shape("t1", "ellipse", 50), shape("t2", "ellipse", 300)]));
  const theirs = boardText("ideas.excalidraw");
  check("a change on both sides is not settled silently", await appears(page.locator(".banner:has-text('已被其他程式修改')"), 8000));
  await sleep(1500);
  check("and the file is left as the other program wrote it", boardText("ideas.excalidraw") === theirs);
  await shot("16-whiteboard-conflict");
  await page.locator(".banner button:has-text('載入檔案的版本')").click();
  check("taking the file's version clears the question", await until(async () => (await page.locator(".banner:has-text('已被其他程式修改')").count()) === 0, 6000));
  await canvasUp();
  await sleep(1500);
  check("and still leaves the file as it was", boardText("ideas.excalidraw") === theirs);

  await sleep(600);
  await draw("d", -260);
  writeFileSync(boardFile("ideas.excalidraw"), scene([shape("z1", "ellipse", 50)]));
  await appears(page.locator(".banner:has-text('已被其他程式修改')"), 8000);
  await page.locator(".banner button:has-text('保留這裡的版本')").click();
  check("keeping this version writes it over the other", await boardHas("ideas.excalidraw", '"diamond"'));
  check("with what was here before the clash", boardText("ideas.excalidraw").includes('"t2"') && !boardText("ideas.excalidraw").includes('"z1"'));
  await saved();

  // Copying the drawing as a picture. The test catches what would go on the
  // clipboard instead of putting it there, so your own clipboard is left alone.
  await page.evaluate(() => {
    window.__copied = [];
    navigator.clipboard.write = async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          const picture = await createImageBitmap(blob);
          window.__copied.push({ type, size: blob.size, width: picture.width, height: picture.height });
          window.__lastPicture = await new Promise((done) => {
            const reader = new FileReader();
            reader.onload = () => done(reader.result);
            reader.readAsDataURL(blob);
          });
        }
      }
    };
  });
  const pngSize = () => page.evaluate(() => window.__copied.at(-1)?.size ?? 0);
  const wb = await page.locator(".whiteboard").boundingBox();
  // Click an empty spot, so nothing is selected.
  await page.mouse.click(wb.x + wb.width / 2, wb.y + wb.height / 2 + 220);
  await sleep(300);
  await page.locator(".block-header button:has-text('複製圖片')").click();
  check("the drawing is copied as a picture", await until(() => page.evaluate(() => window.__copied.length === 1 && window.__copied[0].type === "image/png" && window.__copied[0].size > 500), 8000));
  check("and the button says so", await appears(page.locator(".block-header button:has-text('已複製')")));
  const whole = await pngSize();
  await page.mouse.click(wb.x + wb.width / 2 - 260 + 2, wb.y + wb.height / 2 + 30);
  await sleep(300);
  await until(() => page.locator(".block-header button:has-text('複製圖片')").isVisible(), 4000);
  await page.locator(".block-header button:has-text('複製圖片')").click();
  check("with something selected, only that is copied", await until(async () => (await page.evaluate(() => window.__copied.length)) === 2 && (await pngSize()) < whole, 8000), `whole ${whole}, selected ${await pngSize()}`);
  await page.keyboard.press("Escape");

  // A rectangle marked on the drawing: only what is in it, at twice the size for sharpness.
  const copiedNow = () => page.evaluate(() => window.__copied.length);
  const pick = page.locator(".block-header button:has-text('框選複製')");
  await pick.click();
  check("marking a rectangle is offered over the drawing", await appears(page.locator(".region-picker .region-hint")));
  await page.keyboard.press("Escape");
  check("Esc gives it up", (await until(async () => (await page.locator(".region-picker").count()) === 0, 3000)) && (await copiedNow()) === 2);
  await pick.click();
  await page.mouse.click(wb.x + wb.width / 2, wb.y + wb.height / 2);
  check("so does a click without dragging", (await until(async () => (await page.locator(".region-picker").count()) === 0, 3000)) && (await copiedNow()) === 2);
  const elementsBefore = JSON.parse(boardText("ideas.excalidraw")).elements.length;
  await pick.click();
  await page.mouse.move(wb.x + wb.width / 2 - 300, wb.y + wb.height / 2 - 60);
  await page.mouse.down();
  await page.mouse.move(wb.x + wb.width / 2 - 100, wb.y + wb.height / 2 + 90, { steps: 6 });
  await shot("15c-whiteboard-region");
  await page.mouse.up();
  check("the rectangle is copied as a picture of just that", await until(async () => (await copiedNow()) === 3, 8000));
  const region = await page.evaluate(() => window.__copied.at(-1));
  check("of the rectangle's own shape", region.type === "image/png" && region.width === 400 && region.height === 300 && region.size > 500, JSON.stringify(region));
  check("and the picker is gone", (await page.locator(".region-picker").count()) === 0);
  // Kept beside the screenshots, to be looked at next to the one of the marking.
  writeFileSync(join(shots, "15d-region-copied.png"), Buffer.from((await page.evaluate(() => window.__lastPicture)).split(",")[1], "base64"));
  await sleep(1200);
  check("marking it draws nothing on the whiteboard", JSON.parse(boardText("ideas.excalidraw")).elements.length === elementsBefore);

  // Leaving right after a change saves it.
  await draw("r", 200);
  await openBlock(extra);
  check("leaving the block saves what was just drawn", await until(() => (boardText("ideas.excalidraw").match(/"rectangle"/g) ?? []).length >= 1, 6000));
  await openBlock(ideas);
  await canvasUp();
  const reopened = boardText("ideas.excalidraw");
  await sleep(1500);
  check("coming back reads the file and does not rewrite it", boardText("ideas.excalidraw") === reopened);

  // A file that is already there is opened, never replaced.
  const existing = boardText("existing.excalidraw");
  await addBoard("old", "existing");
  await modal().locator('button[type="submit"]').click();
  await noModal();
  const old = await blockId("old");
  check("the extension is added to the file name", (await blocks()).find((b) => b.id === old)?.file === "existing.excalidraw");
  await canvasUp();
  await sleep(1500);
  check("an existing drawing is opened as it is", boardText("existing.excalidraw") === existing);

  await addBoard("bad", "broken.excalidraw");
  await modal().locator('button[type="submit"]').click();
  await noModal();
  check("a file that is not a drawing says so", await appears(page.locator(".placeholder:has-text('無法開啟這個白板')")));
  await sleep(1200);
  check("and is left exactly as it is", boardText("broken.excalidraw") === "this is not a drawing");
  await shot("17-whiteboard-unreadable");
  const bad = await blockId("bad");
  await row(bad).click({ button: "right" });
  await menuItem("刪除").click();
  await modal().locator("button.danger").click();
  await noModal();
  check("deleting a whiteboard block leaves its file alone", existsSync(boardFile("broken.excalidraw")));

  check("a terminal block has no drawing", (await fails("board_read", { blockId: agent })) === "invalid");
  check("a save over an unseen version is refused", (await fails("board_write", { blockId: ideas, content: "x", expected: 1 })) === "conflict");

  // === An agent that says how it is doing ====================================
  // `claude` here is the stand-in: Flurry gives it its hooks as it would the real one.
  await page.evaluate(() => (window.__flurryNotified = []));
  const notified = () => page.evaluate(() => window.__flurryNotified);
  await addBlock("Tools", { cwd: projA, name: "claude-1", command: "claude --flag" });
  await noModal();
  const claude = await blockId("claude-1");
  check("Claude Code is started with Flurry's hooks, its command as written", await until(async () => (await termText(claude)).replace(/\s/g, "").includes('args=["--flag"]hooks=yes'), 15000), await termText(claude));
  check("the block still shows the command as written", (await invoke("session_list")).find((s) => s.blockId === claude).command === "claude --flag");
  const say = async (line) => invoke("session_write", { id: (await invoke("session_list")).find((s) => s.blockId === claude && s.running).id, data: `${line}\r` });
  const inboxCount = async () => ((await page.locator(".inbox-button").count()) === 0 ? 0 : Number(await page.locator(".inbox-count").innerText()));
  await openBlock(shell);
  await say("hook SessionStart");
  check("its conversation can be gone on with from the start, without it ending", await until(async () => (await blockOf(claude)).resume === "claude --resume 0a1b2c3d-aaaa-bbbb-cccc-000000000001", 6000), JSON.stringify(await blockOf(claude)));
  check("the hook says nothing back to the agent", await shows(claude, "hooked:SessionStart:0:0"));
  await say("hook UserPromptSubmit");
  check("an agent at work shows as working", await hasState(claude, "working"));
  await sleep(4500);
  check("and still does when its output has gone quiet", (await rowState(claude)) === "working" && (await inboxCount()) === 0, await rowState(claude));
  await say('hook Notification {"notification_type":"permission_prompt","message":"Claude needs your permission to use Bash"}');
  check("waiting for permission shows as that", await hasState(claude, "permission"));
  check("and is in the inbox", (await inboxCount()) === 1);
  check("the system is told, once", await until(async () => (await notified()).length === 1, 4000) && (await notified())[0].title === "claude-1：等你回答" && (await notified())[0].body.includes("permission to use Bash"), JSON.stringify(await notified()));
  await shot("17-agent-waiting");
  await say('hook PostToolUse {"tool_name":"Bash"}');
  check("once allowed it is at work again and out of the inbox", (await hasState(claude, "working")) && (await inboxCount()) === 0);
  await say('hook Stop {"last_assistant_message":"All tests pass."}');
  check("a finished turn shows as done and is in the inbox", (await hasState(claude, "done")) && (await inboxCount()) === 1);
  await sleep(600);
  check("but the system is not told of it", (await notified()).length === 1, JSON.stringify(await notified()));
  await page.keyboard.press("Control+Shift+A");
  check("Ctrl+Shift+A goes to the block that needs the user", await until(async () => (await workspace()).activeBlockId === claude, 5000));
  check("which empties the inbox", (await until(async () => (await inboxCount()) === 0, 4000)) && (await rowState(claude)) === "running", await rowState(claude));
  await page.keyboard.press("Control+Shift+A");
  check("with nothing left it says so and stays", await appears(page.locator("text=沒有其他需要你的區塊")) && (await workspace()).activeBlockId === claude);
  check("and that goes away by itself", await until(async () => (await page.locator("text=沒有其他需要你的區塊").count()) === 0, 6000));
  check("the way back is not shown in the list, only kept for the key", (await page.locator(".sidebar").innerText()).includes("回到「") === false);
  await page.keyboard.press("Control+Shift+B");
  check("Ctrl+Shift+B goes back to the block the user was taken from", await until(async () => (await workspace()).activeBlockId === shell, 5000));
  await page.keyboard.press("Control+Shift+B");
  check("and once more leads to where that was asked from", await until(async () => (await workspace()).activeBlockId === claude, 5000));
  await openBlock(shell);
  await until(async () => (await workspace()).activeBlockId === shell, 4000);
  await page.keyboard.press("Control+Shift+B");
  check("having gone back by themselves there is nowhere left to go back to", (await appears(page.locator("text=沒有要回去的區塊"))) && (await workspace()).activeBlockId === shell);
  await until(async () => (await page.locator("text=沒有要回去的區塊").count()) === 0, 6000);
  await openBlock(claude);
  // The shortcuts are looked up in a table, opened from the foot of the list.
  await page.locator(".shortcuts-button").click();
  const table = page.locator(".modal[aria-label='快捷鍵']");
  check("the table of shortcuts opens", await appears(table));
  const listed = await table.innerText().catch(() => "");
  check("it lists the shortcuts that work anywhere, the way back among them", ["Ctrl", "Shift", "B", "回到跳過去之前的地方", "F11", "到下一個需要你的區塊"].every((t) => listed.includes(t)), listed.slice(0, 200));
  await shot("23-shortcuts");
  await page.keyboard.press("Escape");
  check("and Esc closes it", await until(async () => (await table.count()) === 0, 3000));
  await say('hook PreToolUse {"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"Which one?"}]}}');
  check("a question shows as a question", await hasState(claude, "question"));
  await page.locator(".terminal-view").click();
  await page.keyboard.type("x");
  check("answering in the terminal ends the wait", await hasState(claude, "working"));
  await page.keyboard.press("Enter");
  await say('hook StopFailure {"error":"rate_limit"}');
  // Whether it counts as seen at once depends on Flurry's window being the one in front, which a test cannot promise.
  check("a failed turn shows as failed until it is looked at", await until(async () => ["error", "running"].includes(await rowState(claude)), 5000), await rowState(claude));
  await openBlock(shell);
  await say('hook Stop {"last_assistant_message":"Second turn done."}');
  await hasState(claude, "done");

  // === How much the agents have used ========================================
  // Claude Code hands its figures to the program that writes its status line;
  // the stand-in does the same with figures of the test's own.
  {
    const shownBefore = (await workspace()).activeBlockId;
    const box = page.locator(".usage-box");
    const figures = (over) =>
      JSON.stringify({
        session_id: "0a1b2c3d-aaaa-bbbb-cccc-000000000001",
        model: { id: "stand-in", display_name: "Stand-in" },
        cost: { total_cost_usd: 1.25 },
        context_window: { used_percentage: 47.6, total_input_tokens: 95200, context_window_size: 200000 },
        ...over,
      });
    const inTwoHours = Math.floor(Date.now() / 1000) + 2 * 3600 + 40;
    check("nothing is said of the account's allowances until an agent tells of them", (await box.count()) === 0);
    await say(`status ${figures({ rate_limits: { five_hour: { used_percentage: 62, resets_at: inTwoHours }, seven_day: { used_percentage: 34.2, resets_at: inTwoHours + 4 * 86400 } } })}`);
    check("the agent's status line is written by Flurry", await shows(claude, "status:0:Stand-in"), (await termText(claude)).slice(-200));
    check("and says the model's name only: the figures are shown once each, elsewhere", /status:0:Stand-in\s*$/.test((await termText(claude)).trimEnd()), (await termText(claude)).slice(-120));
    check("the allowances are shown under the list", await appears(box) && (await box.locator(".usage-row").count()) === 2);
    check("five hours and the week, each with how much is used", (await box.locator(".usage-row:has-text('5 小時') .usage-percent").innerText()) === "62%" && (await box.locator(".usage-row:has-text('本週') .usage-percent").innerText()) === "34%");
    check("and when the nearer one starts afresh, and how fresh the figures are", /2 小時.*後重置・剛剛更新/.test(await box.locator(".usage-note").innerText()), await box.locator(".usage-note").innerText());
    check("a figure well within its allowance is not marked", (await box.locator(".usage-row.is-warn, .usage-row.is-danger").count()) === 0);
    await openBlock(claude);
    const chip = page.locator(".block-header .usage-chip");
    check("the block's heading says how full its conversation's window is", (await appears(chip)) && (await chip.innerText()) === "上下文 48%");
    check("with the tokens and the estimate behind it", /95\.2k \/ 200k tokens[\s\S]*US\$1\.25/.test(await chip.getAttribute("title")), await chip.getAttribute("title"));
    await shot("22-usage");
    // An agent that says nothing of the allowances (not yet answered, or an account without them) leaves them as they were.
    await say(`status ${figures({ context_window: { used_percentage: 91, total_input_tokens: 182000, context_window_size: 200000 } })}`);
    check("a window that is nearly full is marked", await until(async () => (await chip.innerText()) === "上下文 91%" && (await chip.getAttribute("class")).includes("is-danger"), 5000));
    check("and the allowances stay as last heard", (await box.locator(".usage-row:has-text('5 小時') .usage-percent").innerText()) === "62%");
    await say(`status ${figures({ rate_limits: { five_hour: { used_percentage: 93, resets_at: inTwoHours } } })}`);
    check("an allowance that is nearly used up is marked", await until(async () => (await box.locator(".usage-row.is-danger:has-text('5 小時') .usage-percent").count()) === 1 && (await box.locator(".usage-row:has-text('5 小時') .usage-percent").innerText()) === "93%", 5000));
    check("news of one allowance leaves the other", (await box.locator(".usage-row:has-text('本週') .usage-percent").innerText()) === "34%");
    await say(`status ${figures({ rate_limits: { five_hour: { used_percentage: 5, resets_at: Math.floor(Date.now() / 1000) - 60 }, seven_day: { used_percentage: 34.2, resets_at: inTwoHours + 4 * 86400 } } })}`);
    check("an allowance whose time has passed is not shown as if it still stood", await until(async () => (await box.locator(".usage-row").count()) === 1 && (await box.locator(".usage-row:has-text('本週')").count()) === 1, 5000));
    check("a status line changes nothing of the agent's state", (await rowState(claude)) !== "working");
    // As it was: the block that was shown, the agent's turn done and not yet looked at.
    await openBlock(shownBefore);
    await say('hook Stop {"last_assistant_message":"Second turn done."}');
    await hasState(claude, "done");
  }

  // === A drawing given to an agent ==========================================
  // The stand-in says exactly what reaches it; the clipboard is still the test's own.
  const sendButton = page.locator(".block-header .send-button");
  await say("raw");
  check("the stand-in listens key by key", await shows(claude, "RAW on"));
  await openBlock(ideas);
  await canvasUp();
  const copiedBefore = await page.evaluate(() => window.__copied.length);
  await sendButton.click();
  check("giving a drawing asks whom to", await appears(modal().locator(".send-targets")));
  const offered = await modal().locator(".send-target strong").allTextContents();
  const running = (await invoke("session_list")).filter((s) => s.running).map((s) => s.blockId);
  const here = (await workspace()).projects.flatMap((p) => p.blocks).filter((b) => b.kind === "cli" && running.includes(b.id)).map((b) => b.name);
  check("only this workspace's running CLI blocks are offered", offered.length > 1 && offered.join() === here.join(), `${offered} / ${here}`);
  await modal().locator('.send-target:has(strong:text-is("shell"))').click();
  check("a command line is said to get the words only", await appears(modal().locator(".notice:has-text('不是 Claude Code')")));
  check("and needs words to be given anything", await modal().locator('button[type="submit"]').isDisabled());
  await modal().locator('.send-target:has(strong:text-is("claude-1"))').click();
  await modal().locator("label.field input").fill("照這張圖實作 enemy.gd");
  await shot("15e-send-to-agent");
  await modal().locator('button[type="submit"]').click();
  await noModal();
  check("the button says where it went", await appears(page.locator(".block-header .send-button:has-text('已送到 claude-1')")));
  check("the picture goes on the clipboard", await until(async () => (await page.evaluate(() => window.__copied.length)) === copiedBefore + 1 && (await pngSize()) > 500, 8000));
  check("the agent is asked to paste it, then given the words", await until(async () => /bytes:"\\u001bv"[\s\S]*照這張圖實作 enemy\.gd/.test(await termText(claude)), 8000), (await termText(claude)).slice(-300));
  check("and nothing is sent off for the user", !/\\r|\\n/.test((await termText(claude)).split("RAW on").pop()));
  check("the drawing stays on screen", await page.locator(".whiteboard .excalidraw canvas").first().isVisible());
  await until(() => page.locator(".block-header .send-button:has-text('送給 agent')").isVisible(), 5000);
  await sendButton.click();
  check("the one it went to is offered first next time", await modal().locator('.send-target.is-chosen:has(strong:text-is("claude-1"))').isVisible());
  // A rectangle marked on the drawing instead of what is selected.
  await modal().locator("label.field input").fill("only this part");
  await modal().locator(".send-picture button:has-text('框選範圍')").click();
  check("marking a rectangle to give leaves the dialog for the drawing", (await appears(page.locator(".region-picker .region-hint:has-text('送給 agent')"))) && (await modal().count()) === 0);
  const area = await page.locator(".whiteboard").boundingBox();
  await page.mouse.move(area.x + area.width / 2 - 300, area.y + area.height / 2 - 60);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width / 2 - 100, area.y + area.height / 2 + 90, { steps: 6 });
  await page.mouse.up();
  check("and comes back with the rectangle and what was filled in", (await appears(modal().locator(".send-picture:has-text('框選的範圍（200 × 150）')"))) && (await modal().locator("label.field input").inputValue()) === "only this part" && (await modal().locator('.send-target.is-chosen:has(strong:text-is("claude-1"))').isVisible()));
  await shot("15f-send-region");
  const copiedThen = await page.evaluate(() => window.__copied.length);
  await modal().locator('button[type="submit"]').click();
  await noModal();
  check("only the rectangle is given", await until(async () => (await page.evaluate(() => window.__copied.length)) === copiedThen + 1 && (await page.evaluate(() => window.__copied.at(-1).width)) === 400 && (await page.evaluate(() => window.__copied.at(-1).height)) === 300, 8000), JSON.stringify(await page.evaluate(() => window.__copied.at(-1))));
  check("with its words", await shows(claude, "only this part", 8000));
  await until(() => page.locator(".block-header .send-button:has-text('送給 agent')").isVisible(), 5000);
  await sendButton.click();
  check("a new giving starts without the old rectangle", await appears(modal().locator(".send-picture:has-text('選取的圖形')")));
  // Enter pressed for the user: only when asked for, and after the picture.
  const atOnce = modal().locator(".send-at-once input");
  check("Enter is not pressed for the user unless asked", !(await atOnce.isChecked()) && (await modal().locator('button[type="submit"]').innerText()) === "送到輸入列");
  await modal().locator('.send-target:has(strong:text-is("shell"))').click();
  check("and cannot be asked for on a command line", (await atOnce.count()) === 0);
  await modal().locator('.send-target:has(strong:text-is("claude-1"))').click();
  await atOnce.check();
  check("asking for it says what will happen", (await modal().locator('button[type="submit"]').innerText()) === "送出" && (await modal().locator("p:has-text('替你按 Enter 送出')").isVisible()));
  await modal().locator("label.field input").fill("send this now");
  await shot("15g-send-at-once");
  await modal().locator('button[type="submit"]').click();
  await noModal();
  check("then the words are followed by Enter", await until(async () => /send this now"\s*bytes:"\\r"/.test(await termText(claude)), 8000), (await termText(claude)).slice(-200));
  check("and the button says it was sent", await appears(page.locator(".block-header .send-button:has-text('已送出給 claude-1')")));
  await until(() => page.locator(".block-header .send-button:has-text('送給 agent')").isVisible(), 5000);
  await sendButton.click();
  check("the choice is kept for next time", await atOnce.isChecked());
  await atOnce.uncheck();
  await modal().locator(".send-picture button:has-text('框選範圍')").click();
  await appears(page.locator(".region-picker"));
  await page.keyboard.press("Escape");
  check("Esc while marking goes back to the dialog", await appears(modal().locator(".send-picture:has-text('選取的圖形')")));
  await page.keyboard.press("Escape");
  await noModal();

  // === A screenshot marked and given to an agent ============================
  // What the clipboard holds is the test's own here too: a file stands for it,
  // so your clipboard is neither read nor set.
  {
    const clipboardHolds = (width, height) => {
      if (!width) return rmSync(clipboardFile, { force: true });
      const bytes = Buffer.alloc(8 + width * height * 4);
      bytes.writeUInt32LE(width, 0);
      bytes.writeUInt32LE(height, 4);
      // Greys and blues only, so that red in what is given can only be the pen's.
      for (let i = 0; i < width * height; i += 1) {
        const stripe = Math.floor((i % width) / 40) % 2;
        bytes.set(stripe ? [40, 60, 160, 255] : [200, 205, 210, 255], 8 + i * 4);
      }
      writeFileSync(clipboardFile, bytes);
    };
    const marking = page.locator(".annotate");
    const ideasThen = boardText("ideas.excalidraw");
    const blocksThen = (await blocks()).length;
    const whiteboardChoice = await page.evaluate(() => [localStorage.getItem("flurry.sendEnter"), localStorage.getItem(`flurry.sendTo.${"x"}`)].join());

    clipboardHolds(0, 0);
    await page.keyboard.press("Control+Shift+S");
    check("Ctrl+Shift+S opens a surface to mark a screenshot on", await appears(marking));
    check("it says when the clipboard holds no picture", await appears(marking.locator(".annotate-head:has-text('剪貼簿裡沒有圖片')")));
    check("the pen is in hand from the start", await until(() => marking.locator('[data-testid="toolbar-freedraw"]').isChecked(), 30000));
    await marking.locator('select[aria-label="送給"]').selectOption({ label: await marking.locator('select[aria-label="送給"] option:has-text("claude-1")').innerText() });
    await marking.locator('button[type="submit"]').click();
    check("with nothing on it there is nothing to give", await appears(page.locator(".toast:has-text('還沒有東西可以送')")));
    check("and it stays open", await marking.isVisible());
    await page.locator(".toast button").click();
    await marking.locator(".annotate-close").click();
    check("it is closed by its button", await until(async () => (await marking.count()) === 0, 4000));

    clipboardHolds(640, 360);
    const givenBefore = await page.evaluate(() => window.__copied.length);
    await page.locator(".sidebar-footer .annotate-button").click();
    check("the list's button opens it too, with the screenshot already there", (await appears(marking)) && (await until(() => marking.locator('[data-testid="toolbar-freedraw"]').isChecked(), 30000)) && (await appears(marking.locator(".annotate-head:has-text('再貼一張')"))), `${await marking.locator(".annotate-head").innerText().catch(() => "gone")} / ${await page.locator(".toast").innerText().catch(() => "no toast")}`);
    await sleep(600);
    const ground = await marking.locator(".annotate-canvas").boundingBox();
    const cx = ground.x + ground.width / 2;
    const cy = ground.y + ground.height / 2;
    await page.mouse.move(cx - 60, cy - 20);
    await page.mouse.down();
    await page.mouse.move(cx + 40, cy + 30, { steps: 8 });
    await page.mouse.move(cx - 20, cy + 40, { steps: 6 });
    await page.mouse.up();
    check("every running CLI block of the workspace can be chosen", (await marking.locator('select[aria-label="送給"] option').count()) > 1);
    await marking.locator('select[aria-label="送給"]').selectOption(claude);
    await marking.locator(".annotate-words").fill("血條跟頭像重疊 mark-one");
    await shot("21-annotate");
    await marking.locator('button[type="submit"]').click();
    check("giving it closes the surface and says where it went", await until(async () => (await marking.count()) === 0, 8000) && (await appears(page.locator(".annotate-said:has-text('已送到 claude-1')"))));
    const given = await page.evaluate(() => window.__copied.at(-1));
    check("the screenshot goes on the clipboard at its own size", (await page.evaluate(() => window.__copied.length)) === givenBefore + 1 && given.width === 656 && given.height === 376, JSON.stringify(given));
    const reds = await page.evaluate(async () => {
      const picture = await createImageBitmap(await (await fetch(window.__lastPicture)).blob());
      const canvas = new OffscreenCanvas(picture.width, picture.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(picture, 0, 0);
      const data = ctx.getImageData(0, 0, picture.width, picture.height).data;
      let red = 0;
      let blue = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 190 && data[i + 1] < 90 && data[i + 2] < 90) red += 1;
        if (data[i] === 40 && data[i + 1] === 60 && data[i + 2] === 160) blue += 1;
      }
      return { red, blue };
    });
    check("with the screenshot as it was and the red marks drawn on it", reds.red > 50 && reds.blue > 50000, JSON.stringify(reds));
    check("the agent is asked to paste it, then given the words", await until(async () => /bytes:"\\u001bv"\s*bytes:"血條跟頭像重疊 mark-one"/.test(await termText(claude)), 8000), (await termText(claude)).slice(-300));
    check("and nothing is sent off for the user", !/\\r|\\n/.test((await termText(claude)).split("mark-one").pop()));
    check("nothing was saved: no whiteboard changed and no block made", boardText("ideas.excalidraw") === ideasThen && (await blocks()).length === blocksThen);

    // Again: the choice is remembered, a command line cannot be given one, and Enter can be asked for.
    await page.keyboard.press("Control+Shift+S");
    await appears(marking);
    await until(() => marking.locator('[data-testid="toolbar-freedraw"]').isChecked(), 30000);
    check("the agent last given one is offered first", (await marking.locator('select[aria-label="送給"]').inputValue()) === claude);
    await marking.locator('select[aria-label="送給"]').selectOption(shell);
    check("a command line cannot be given a screenshot", (await appears(marking.locator(".annotate-plain:has-text('不是 Claude Code')"))) && (await marking.locator('button[type="submit"]').isDisabled()));
    await marking.locator('select[aria-label="送給"]').selectOption(claude);
    await marking.locator(".annotate-at-once input").check();
    check("asking for Enter says so on the button", (await marking.locator('button[type="submit"]').innerText()) === "送出");
    await marking.locator(".annotate-words").fill("mark-two now");
    await marking.locator('button[type="submit"]').click();
    check("then the words are followed by Enter", await until(async () => /mark-two now"\s*bytes:"\\r"/.test(await termText(claude)), 8000), (await termText(claude)).slice(-200));
    check("and it says it was sent", await appears(page.locator(".annotate-said:has-text('已送出給 claude-1')")));
    check("what a whiteboard remembers of giving is left as it was", (await page.evaluate(() => [localStorage.getItem("flurry.sendEnter"), localStorage.getItem(`flurry.sendTo.${"x"}`)].join())) === whiteboardChoice && (await page.evaluate(() => localStorage.getItem("flurry.annotate.sendEnter"))) === "1");
    await page.keyboard.press("Control+Shift+S");
    await appears(marking);
    await marking.locator(".annotate-at-once input").uncheck();
    await marking.locator(".annotate-close").click();
    await until(async () => (await marking.count()) === 0, 4000);

    clipboardHolds(0, 0);
  }

  await openBlock(claude);
  await page.locator(".terminal-view").click();
  await page.keyboard.press("Control+d");
  check("the stand-in listens by the line again", await shows(claude, "RAW off"));
  // As it was left before: the command line on screen, the agent's turn done and not yet looked at.
  await openBlock(shell);
  await say('hook Stop {"last_assistant_message":"Second turn done."}');
  await hasState(claude, "done");

  const dpr = await page.evaluate(() => window.devicePixelRatio);
  // === A windows block =======================================================
  const sessionsThen = (await invoke("session_list")).length;
  const firstProject = (await workspace()).projects[0].name;
  await page.locator(`.project-head:has-text("${firstProject}")`).hover();
  await page.locator(`button[aria-label="在「${firstProject}」新增工作區塊"]`).click();
  await modal().locator('.kind-option:has-text("監控板")').click();
  check("a windows block asks for no folder, command or file", (await modal().locator('input[placeholder^="例如 C:"], #block-command, #block-file').count()) === 0);
  await fillBlock({ name: "desk" });
  await modal().locator('button[type="submit"]').click();
  await noModal();
  const desk = await blockId("desk");
  const deskBlock = async () => (await blocks()).find((b) => b.id === desk);
  const panes = async () => (await deskBlock()).panes;
  const paneOf = async (id) => (await panes()).find((p) => p.blockId === id);
  const pane = (id) => page.locator(`.pane[data-block="${id}"]`);
  check("the windows block was created and is shown", (await deskBlock())?.kind === "windows" && (await deskBlock()).cwd === "" && (await workspace()).activeBlockId === desk);
  check("it starts empty and says how to fill it", await appears(page.locator(".windows-empty:has-text('還沒有視窗')")));
  check("it has no program and no state mark", (await rowState(desk)) === "none" && (await invoke("session_list")).length === sessionsThen);

  // From the header's menu.
  await page.locator(".block-header button:has-text('加入區塊')").first().click();
  check("the menu offers the other blocks, not itself", (await menuItem("加入「agent-1」").count()) === 1 && (await menuItem("加入「desk」").count()) === 0);
  await menuItem("加入「agent-1」").click();
  check("a block is given a window", await until(async () => (await panes()).length === 1 && (await pane(agent).count()) === 1, 5000));
  check("the window shows the block's running program", await until(() => pane(agent).locator(".terminal-host").isVisible(), 5000) && (await termText(agent)).includes("FAKE-AGENT ready"));
  check("and started nothing new", (await invoke("session_list")).length === sessionsThen);

  // Dragged from the list.
  const ground = await page.locator(".windows-canvas").boundingBox();
  await drag(row(files), ground.x + ground.width - 420, ground.y + 40);
  check("a block dragged from the list gets a window where it is let go", await until(async () => (await panes()).length === 2, 5000));
  const filesBox = await pane(files).boundingBox();
  check("at that place", Math.abs(filesBox.x - (ground.x + ground.width - 420)) < 3 && Math.abs(filesBox.y - (ground.y + 40)) < 3, JSON.stringify(filesBox));
  check("the drag moved no block in the list", (await layout()).includes("files"));
  check("the directory window lists its folder", await until(async () => (await pane(files).locator(".file-row").count()) > 3, 6000));

  // From the menu of the empty ground.
  await page.mouse.click(ground.x + 40, ground.y + ground.height - 200, { button: "right" });
  check("blocks that have a window are not offered again", (await menuItem("加入「agent-1」").count()) === 0 && (await menuItem("加入「files」").count()) === 0);
  await menuItem("加入「ideas」").click();
  check("a whiteboard is shown in a window too, as a picture", await until(async () => (await pane(ideas).locator(".still-picture svg").count()) === 1 && (await pane(ideas).locator(".excalidraw").count()) === 0, 30000));
  check("three blocks are on screen at once", (await panes()).length === 3 && (await page.locator(".pane").count()) === 3);

  // Moving and sizing.
  const was = await paneOf(agent);
  const title = await center(pane(agent).locator(".pane-name"));
  await drag(pane(agent).locator(".pane-name"), title.x + 4 + 120, title.y + 10 + 60);
  const moved = await paneOf(agent);
  check("a window is moved by its title", moved.x === was.x + 124 && moved.y === was.y + 70 && moved.w === was.w && moved.h === was.h, JSON.stringify([was, moved]));
  const corner = await center(pane(agent).locator(".edge-se"));
  await drag(pane(agent).locator(".edge-se"), corner.x + 4 - 150, corner.y + 10 - 80);
  const sized = await paneOf(agent);
  check("and sized by its corner, staying where it is", sized.x === moved.x && sized.y === moved.y && sized.w === moved.w - 146 && sized.h === moved.h - 70, JSON.stringify([moved, sized]));
  check("touching a window brings it in front", (await panes()).at(-1).blockId === agent);
  // A monitoring board is for watching: nothing typed there reaches the program.
  await pane(agent).locator(".terminal-view").click();
  await page.keyboard.type("typed on the board");
  await page.keyboard.press("Enter");
  await sleep(1200);
  check("a program on a monitoring board cannot be typed to", !(await termText(agent)).includes("TYPED ON THE BOARD"), (await termText(agent)).slice(-200));
  check("nor started, ended or set up from there", (await pane(agent).locator(".block-header button").count()) === 0 && (await pane(agent).locator(".status-chip").count()) === 1);
  check("files are looked at there, not made", (await pane(files).locator(".block-header button:has-text('新增檔案'), .block-header button:has-text('設定')").count()) === 0 && (await pane(files).locator(".block-header button:has-text('重新整理')").count()) === 1);
  await pane(files).locator(".file-row").first().click({ button: "right" });
  check("nor renamed, moved or deleted", (await menuItem("在檔案總管顯示").count()) === 1 && (await menuItem("刪除").count()) === 0 && (await menuItem("重新命名").count()) === 0 && (await menuItem("新增檔案").count()) === 0);
  await page.keyboard.press("Escape");
  // What its program prints is shown all the same.
  await invoke("session_write", { id: (await invoke("session_list")).find((x) => x.blockId === agent && x.running).id, data: "in a window\r" });
  check("what the program prints is shown there", await shows(agent, "got:IN A WINDOW"));
  await sleep(4500);
  check("a program in a window on screen leaves no news mark", (await rowState(agent)) !== "unread", await rowState(agent));
  await shot("18-windows");

  // Moving the ground moves everything.
  const beforePan = await pane(files).boundingBox();
  await page.mouse.move(ground.x + ground.width - 30, ground.y + ground.height - 30);
  await page.mouse.down();
  await page.mouse.move(ground.x + ground.width - 110, ground.y + ground.height - 80, { steps: 6 });
  await page.mouse.up();
  await sleep(300);
  const afterPan = await pane(files).boundingBox();
  check("dragging the ground moves every window together", (await deskBlock()).panX === -80 && (await deskBlock()).panY === -50 && Math.round(afterPan.x - beforePan.x) === -80 && Math.round(afterPan.y - beforePan.y) === -50, JSON.stringify([await deskBlock(), beforePan, afterPan]));
  check("without changing where they are on it", (await paneOf(agent)).x === sized.x);

  // Going to a window that is partly out of view.
  await page.locator(".block-header button:has-text('找視窗')").first().click();
  await menuItem("ideas").click();
  const found = await pane(ideas).boundingBox();
  check("a window can be gone to", await until(async () => (await panes()).at(-1).blockId === ideas, 4000) && Math.abs(found.x - ground.x - 32) < 3 && Math.abs(found.y - ground.y - 32) < 3, JSON.stringify(found));
  await sleep(400);

  // A whiteboard on a monitoring board is a picture: nothing is drawn on it.
  const drawn = JSON.parse(boardText("ideas.excalidraw")).elements.filter((e) => !e.isDeleted).length;
  const drawnText = boardText("ideas.excalidraw");
  const ib = await pane(ideas).locator(".pane-body").boundingBox();
  await page.mouse.click(ib.x + ib.width / 2, ib.y + ib.height / 2 + 60);
  await page.keyboard.press("r");
  await page.mouse.move(ib.x + ib.width / 2, ib.y + ib.height / 2 - 60);
  await page.mouse.down();
  await page.mouse.move(ib.x + ib.width / 2 + 90, ib.y + ib.height / 2, { steps: 6 });
  await page.mouse.up();
  await sleep(1500);
  check("nothing can be drawn on a whiteboard there, and its file is left alone", boardText("ideas.excalidraw") === drawnText && (await pane(ideas).locator(".excalidraw").count()) === 0);

  // === The whole surface, smaller =========================================
  const zoomOf = async () => (await deskBlock()).zoom;
  const fullWidth = (await pane(ideas).boundingBox()).width;
  for (let i = 0; i < 3; i += 1) await page.locator(".zoom-control button[aria-label='縮小']").click();
  check("the surface can be shown at half size, and that is kept", await until(async () => (await zoomOf()) === 50, 4000), String(await zoomOf()));
  const halfWidth = (await pane(ideas).boundingBox()).width;
  check("every window is drawn at half size, its own size unchanged", Math.abs(halfWidth - fullWidth / 2) < 2 && (await paneOf(ideas)).w === Math.round(fullWidth) - 0, JSON.stringify([fullWidth, halfWidth, await paneOf(ideas)]));
  await page.locator(".block-header button:has-text('找視窗')").first().click();
  await menuItem("agent-1").click();
  await sleep(500);
  const smallAt = await paneOf(agent);
  const smallTitle = await center(pane(agent).locator(".pane-name"));
  await drag(pane(agent).locator(".pane-name"), smallTitle.x + 60, smallTitle.y + 30);
  const smallMoved = await paneOf(agent);
  check("a window follows the pointer at half size", smallMoved.x === smallAt.x + 120 && smallMoved.y === smallAt.y + 60, JSON.stringify([smallAt, smallMoved]));
  check("a drawing is a picture at any size", await until(async () => (await pane(ideas).locator(".still-picture svg").count()) === 1 && (await pane(ideas).locator(".excalidraw").count()) === 0, 8000));
  check("and its file is as it was", JSON.parse(boardText("ideas.excalidraw")).elements.filter((e) => !e.isDeleted).length === drawn);
  await shot("18b-windows-zoomed");
  // Smaller still, a terminal is a card of its state.
  await page.locator(".block-header button:has-text('加入區塊')").first().click();
  await menuItem("加入「claude-1」").click();
  await until(async () => (await panes()).length === 4, 5000);
  for (let i = 0; i < 2; i += 1) await page.locator(".zoom-control button[aria-label='縮小']").click();
  await until(async () => (await zoomOf()) === 25, 4000);
  check("too small to read, a terminal is a card of its state", (await appears(pane(agent).locator(".status-card:has-text('執行中')"))) && (await pane(agent).locator(".terminal-view").count()) === 0);
  check("with the last thing its agent said", await appears(pane(claude).locator(".status-card.needs-me:has-text('完成'):has-text('Second turn done.')")));
  check("a card's letters stay readable", (await pane(claude).locator(".card-state").boundingBox()).height >= 14);
  await shot("18c-windows-cards");
  await page.keyboard.press("Control+Shift+A");
  check("going to a block that needs you leaves the monitoring board for the block itself, where it can be answered", await until(async () => (await workspace()).activeBlockId === claude && (await inboxCount()) === 0, 5000), String((await workspace()).activeBlockId));
  await openBlock(desk);
  await until(async () => (await page.locator(".pane").count()) === 4, 6000);
  for (let i = 0; i < 2; i += 1) await page.locator(".zoom-control button[aria-label='放大']").click();
  await until(async () => (await zoomOf()) === 50, 4000);
  check("and a terminal again when it can be read", await appears(pane(agent).locator(".terminal-view")));
  await page.locator(".block-header button:has-text('找視窗')").first().click();
  await menuItem("claude-1").click();
  await sleep(500);
  await pane(claude).locator(".pane-close:not(.pane-alone)").click();
  await until(async () => (await panes()).length === 3, 5000);
  await page.mouse.move(ground.x + ground.width - 12, ground.y + ground.height - 12);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  check("Ctrl and the wheel size it too", await until(async () => (await zoomOf()) === 55, 4000), String(await zoomOf()));
  check("without sizing the page itself", (await page.evaluate(() => window.devicePixelRatio)) === dpr);
  await page.locator(".zoom-control .zoom-value").click();
  check("and it goes back to full size", await until(async () => (await zoomOf()) === 100, 4000) && (await until(() => pane(ideas).locator(".still-picture svg").first().isVisible(), 15000)));
  await sleep(400);

  // One block alone, then back.
  await openBlock(agent);
  check("a block with a window can still be shown alone, with all it has shown", await until(async () => (await page.locator(".pane").count()) === 0 && (await termText(agent)).includes("got:IN A WINDOW"), 5000));
  await typeLine("typed alone");
  check("and typed to there, as ever", await shows(agent, "got:TYPED ALONE"));
  await openBlock(desk);
  await until(async () => (await page.locator(".pane").count()) === 3, 6000);
  await page.locator(".block-header button:has-text('找視窗')").first().click();
  await menuItem("files").click();
  await sleep(500);
  await pane(files).locator(".pane-alone").click();
  check("a window's own button goes to its block alone", await until(async () => (await workspace()).activeBlockId === files && (await page.locator(".pane").count()) === 0, 5000));
  await openBlock(desk);
  check("and is in its window again on coming back", await until(async () => (await page.locator(".pane").count()) === 3 && (await pane(agent).locator(".terminal-host").isVisible()), 6000));

  // Closing a window, and a block that is deleted.
  await page.locator(".block-header button:has-text('找視窗')").first().click();
  await menuItem("agent-1").click();
  await sleep(300);
  await pane(agent).locator(".pane-close:not(.pane-alone)").click();
  check("closing a window takes only the window", await until(async () => (await panes()).length === 2, 5000) && (await blockId("agent-1")) === agent);
  check("its program runs on", (await invoke("session_list")).some((s) => s.blockId === agent && s.running));
  await page.locator(".block-header button:has-text('加入區塊')").first().click();
  await menuItem("加入「old」").click();
  await until(async () => (await panes()).length === 3, 5000);
  await row(old).click({ button: "right" });
  await menuItem("刪除").click();
  await modal().locator("button.danger").click();
  await noModal();
  check("deleting a block closes its window", await until(async () => (await panes()).length === 2 && (await pane(old).count()) === 0, 5000));
  await page.locator(".block-header button:has-text('加入區塊')").first().click();
  check("and it is no longer offered", (await menuItem("加入「old」").count()) === 0);
  await menuItem("加入「agent-1」").click();
  await until(async () => (await panes()).length === 3, 5000);
  check("a windows block cannot be put in a window", (await fails("set_panes", { id: desk, panes: [{ blockId: desk, x: 0, y: 0, w: 400, h: 300 }], panX: 0, panY: 0 })) === "invalid");
  check("nor can a block that is not a windows block have windows", (await fails("set_panes", { id: agent, panes: [], panX: 0, panY: 0 })) === "invalid");

  // === A split block: the area in cells, each worked in ====================
  await page.locator(`.project-head:has-text("${firstProject}")`).hover();
  await page.locator(`button[aria-label="在「${firstProject}」新增工作區塊"]`).click();
  await modal().locator('.kind-option:has-text("多視窗")').click();
  check("a split block asks for no folder, command or file", (await modal().locator('input[placeholder^="例如 C:"], #block-command, #block-file').count()) === 0);
  await fillBlock({ name: "tiles" });
  await modal().locator('button[type="submit"]').click();
  await noModal();
  const tiles = await blockId("tiles");
  const tilesBlock = async () => (await blocks()).find((b) => b.id === tiles);
  const cells = async () => (await tilesBlock()).cells;
  const cell = (i) => page.locator(`.split-cell[data-index="${i}"]`);
  const sessionsAtTiles = (await invoke("session_list")).length;
  check("a split block starts as two empty halves", (await tilesBlock()).kind === "split" && (await tilesBlock()).layout === "halves" && (await cells()).join() === "," && (await page.locator(".split-cell .split-empty").count()) === 2);
  check("it has no program and no state mark", (await rowState(tiles)) === "none");
  await cell(0).locator("button:has-text('加入區塊')").click();
  check("an empty cell offers the other blocks, not blocks that show blocks", (await menuItem("加入「agent-1」").count()) === 1 && (await menuItem("加入「tiles」").count()) === 0 && (await menuItem("加入「desk」").count()) === 0);
  await menuItem("加入「agent-1」").click();
  check("a block is shown in the cell", await until(async () => (await cells())[0] === agent && (await cell(0).locator(".terminal-host").isVisible()), 6000));
  check("and nothing was started by that", (await invoke("session_list")).length === sessionsAtTiles);
  await cell(0).locator(".terminal-view").click();
  await page.keyboard.type("in a cell");
  await page.keyboard.press("Enter");
  check("its program is typed to in the cell", await shows(agent, "got:IN A CELL"));
  const secondCell = await cell(1).boundingBox();
  await drag(row(files), secondCell.x + secondCell.width / 2, secondCell.y + secondCell.height / 2);
  check("a block dragged from the list is shown in the cell it is let go over", await until(async () => (await cells()).join() === `${agent},${files}`, 5000), String(await cells()));
  check("files are managed in a cell as anywhere", await appears(cell(1).locator(".block-header button:has-text('新增檔案')")));
  check("the cells fill the area between them", Math.abs((await cell(0).boundingBox()).width + (await cell(1).boundingBox()).width - (await page.locator(".split-area").boundingBox()).width) < 2);
  await shot("19-split");

  // Another layout, and its lines.
  await page.locator(".layout-picker button[aria-label='四宮格']").click();
  check("another layout keeps the blocks and adds empty cells", await until(async () => (await tilesBlock()).layout === "quad" && (await cells()).join() === `${agent},${files},,` && (await page.locator(".split-cell").count()) === 4, 5000), JSON.stringify(await tilesBlock()));
  const splitArea = await page.locator(".split-area").boundingBox();
  const upright = await page.locator(".split-line.line-x").boundingBox();
  await page.mouse.move(upright.x + upright.width / 2, splitArea.y + 30);
  await page.mouse.down();
  await page.mouse.move(upright.x + upright.width / 2 + 120, splitArea.y + 30, { steps: 6 });
  await page.mouse.up();
  const wanted = Math.round(500 + (120 / splitArea.width) * 1000);
  check("a line between cells is dragged to divide the splitArea otherwise", await until(async () => Math.abs((await tilesBlock()).ratios[0] - wanted) <= 2 && (await tilesBlock()).ratios[1] === 500, 5000), JSON.stringify([(await tilesBlock()).ratios, wanted]));
  check("and the cells follow it", Math.abs((await cell(0).boundingBox()).width - splitArea.width * ((await tilesBlock()).ratios[0] / 1000)) < 2);
  const fromTitle = await center(cell(0).locator(".pane-name"));
  const toCell = await cell(3).boundingBox();
  await drag(cell(0).locator(".pane-name"), toCell.x + toCell.width / 2, toCell.y + toCell.height / 2);
  check("a cell carried by its title to another changes places with it", await until(async () => (await cells()).join() === `,${files},,${agent}`, 5000), String(await cells()) + JSON.stringify(fromTitle));
  check("and its program is still the one shown", (await cell(3).locator(".terminal-host").isVisible()) && (await termText(agent)).includes("got:IN A CELL"));

  // A whiteboard in a cell is drawn on.
  await cell(0).locator("button:has-text('加入區塊')").click();
  await menuItem("加入「ideas」").click();
  check("a whiteboard in a cell can be drawn on", await until(() => cell(0).locator(".excalidraw canvas").first().isVisible(), 30000));
  await sleep(600);
  const inCell = JSON.parse(boardText("ideas.excalidraw")).elements.filter((e) => !e.isDeleted).length;
  const cb = await cell(0).locator(".excalidraw").boundingBox();
  await page.mouse.click(cb.x + cb.width / 2, cb.y + cb.height - 60);
  await page.keyboard.press("r");
  await page.mouse.move(cb.x + cb.width / 2 - 40, cb.y + cb.height - 150);
  await page.mouse.down();
  await page.mouse.move(cb.x + cb.width / 2 + 40, cb.y + cb.height - 100, { steps: 6 });
  await page.mouse.up();
  check("what is drawn there is saved to its file", await until(() => JSON.parse(boardText("ideas.excalidraw")).elements.filter((e) => !e.isDeleted).length === inCell + 1, 8000));
  await shot("19b-split-quad");

  // Taken from a cell to a block shown by itself, the way back is to that cell.
  await cell(1).locator(".pane-name").click();
  await say('hook PermissionRequest {"tool_name":"Bash","tool_input":{"command":"npm test"}}');
  await until(async () => (await inboxCount()) === 1, 6000);
  await page.keyboard.press("Control+Shift+A");
  check("a block that waits outside the split block is shown by itself", await until(async () => (await workspace()).activeBlockId === claude, 5000));
  await page.keyboard.press("Control+Shift+B");
  check("going back returns to the split block and the cell that had the keyboard", await until(async () => (await workspace()).activeBlockId === tiles && ((await cell(1).getAttribute("class")) ?? "").includes("is-front"), 5000), await cell(1).getAttribute("class").catch(() => "none"));
  await say('hook PostToolUse {"tool_name":"Bash"}');
  await hasState(claude, "working");

  // A block that needs the user and is in a cell is gone to where it is.
  await cell(2).locator("button:has-text('加入區塊')").click();
  await menuItem("加入「claude-1」").click();
  await until(async () => (await cells())[2] === claude, 5000);
  await cell(1).locator(".pane-name").click();
  await say('hook PermissionRequest {"tool_name":"Bash","tool_input":{"command":"npm test"}}');
  check("a block in a cell that waits is counted", await until(async () => (await inboxCount()) === 1, 6000));
  await page.keyboard.press("Control+Shift+A");
  check("going to it stays on the split block and gives its cell the keyboard", await until(async () => (await workspace()).activeBlockId === tiles && (await cell(2).getAttribute("class")).includes("is-front"), 5000));
  await page.keyboard.press("Control+Shift+B");
  check("going back gives the keyboard to the cell that had it", await until(async () => (await workspace()).activeBlockId === tiles && (await cell(1).getAttribute("class")).includes("is-front") && !(await cell(2).getAttribute("class")).includes("is-front"), 5000));
  await say('hook Stop {"last_assistant_message":"Second turn done."}');
  await cell(2).locator(".pane-name").click();

  // Fewer cells: the later blocks are no longer shown, and nothing ends.
  await page.locator(".layout-picker button[aria-label='左右']").click();
  check("a layout with fewer cells keeps the first blocks", await until(async () => (await tilesBlock()).layout === "halves" && (await cells()).join() === `${ideas},${files}`, 5000), String(await cells()));
  check("the programs no longer shown run on", (await invoke("session_list")).filter((x) => x.running).length === sessionsAtTiles);
  await cell(1).locator(".pane-close:not(.pane-alone)").click();
  check("a block taken out of its cell leaves the cell empty", await until(async () => (await cells()).join() === `${ideas},`, 5000) && (await blockId("files")) === files);
  await cell(0).locator(".pane-alone").click();
  check("a cell's own button goes to its block alone", await until(async () => (await workspace()).activeBlockId === ideas, 5000));
  await openBlock(tiles);
  await until(async () => (await page.locator(".split-cell").count()) === 2, 5000);
  check("a block that shows blocks cannot be put in a cell", (await fails("set_split", { id: tiles, layout: "halves", cells: [desk, ""], ratios: [] })) === "invalid" && (await fails("set_split", { id: tiles, layout: "halves", cells: [tiles], ratios: [] })) === "invalid");
  check("nor a split block on a monitoring board", (await fails("set_panes", { id: desk, panes: [{ blockId: tiles, x: 0, y: 0, w: 400, h: 300 }], panX: 0, panY: 0 })) === "invalid");
  check("nor an unknown layout chosen", (await fails("set_split", { id: tiles, layout: "spiral", cells: [], ratios: [] })) === "invalid");

  // === Focus mode ==========================================================
  const focusOn = () => page.evaluate(() => document.documentElement.hasAttribute("data-focus"));
  const wide = (await page.locator(".main").boundingBox()).width;
  await page.keyboard.press("F11");
  check("F11 leaves only the block: the list is put away", await until(async () => (await focusOn()) && !(await page.locator(".sidebar").isVisible()), 5000));
  check("and the block takes the room", await until(async () => (await page.locator(".main").boundingBox()).width > wide + 200, 5000));
  check("the window fills the screen", await until(() => page.evaluate(() => window.innerWidth >= screen.width - 2 && window.innerHeight >= screen.height - 2), 5000), JSON.stringify(await page.evaluate(() => [window.innerWidth, screen.width, window.innerHeight, screen.height])));
  await shot("20-focus");
  await page.mouse.move(600, 300);
  await page.mouse.move(600, 2);
  check("the top edge shows the way out", await until(async () => (await page.locator(".focus-exit").boundingBox()).y >= 0, 3000));
  await page.locator(".focus-exit").click();
  check("which brings the list back", await until(async () => !(await focusOn()) && (await page.locator(".sidebar").isVisible()), 5000));
  await page.locator(".sidebar-footer .focus-button").click();
  check("the list's own button goes into focus mode too", await until(focusOn, 4000));
  await page.keyboard.press("F11");
  check("and F11 comes out of it", await until(async () => !(await focusOn()), 4000));
  await until(() => page.evaluate(() => window.innerHeight < screen.height - 2), 5000);
  await sleep(500);

  // The split block is taken away again, so what follows finds things as before.
  await row(tiles).click({ button: "right" });
  await menuItem("刪除").click();
  await modal().locator("button.danger").click();
  await noModal();
  check("deleting a split block ends nothing", (await blockId("tiles")) === undefined && (await invoke("session_list")).filter((x) => x.running).length === sessionsAtTiles);
  await openBlock(desk);
  await until(async () => (await page.locator(".pane").count()) === 3, 6000);
  const deskBefore = JSON.stringify(await deskBlock());
  await openBlock(extra);

  // === A changes block ======================================================
  {
    // What the agent did: changed, added, deleted; and something outside the block's folder.
    writeFileSync(join(gameDir, "player.gd"), "extends Node\nvar speed = 200\n");
    writeFileSync(join(gameDir, "README.md"), "# game\n\nMove with the stick.\n");
    rmSync(join(gameDir, "settings.json"));
    writeFileSync(join(gameDir, "debug.log"), "x".repeat(2048));
    writeFileSync(join(gameDir, ".env"), "KEY=abc123\n");
    writeFileSync(join(repoDir, "top.txt"), "changed outside\n");
    const remembered = () =>
      page.evaluate(() =>
        Object.keys(localStorage)
          .filter((k) => k.startsWith("flurry.sendTo.") || k.startsWith("flurry.annotate.") || k === "flurry.sendEnter")
          .sort()
          .map((k) => `${k}=${localStorage.getItem(k)}`)
          .join("|"),
      );
    const givingBefore = await remembered();

    await page.locator('.project-head:has-text("Tools")').hover();
    await page.locator('button[aria-label="在「Tools」新增工作區塊"]').click();
    await modal().locator('.kind-option:has-text("變更")').click();
    check("a changes block asks for a folder, not a command or file", (await modal().locator('input[placeholder^="例如 C:"]').count()) === 1 && (await modal().locator("#block-command, #block-file").count()) === 0);
    await fillBlock({ cwd: gameDir, name: "changes" });
    await modal().locator('button[type="submit"]').click();
    await noModal();
    const changes = await blockId("changes");
    const changeRow = (path) => page.locator(`.change-row[data-path="${path}"]`);
    const listedPaths = async () => (await page.locator(".change-row").evaluateAll((rows) => rows.map((r) => r.dataset.path))).join(",");
    const count = () => row(changes).locator(".block-count").innerText().catch(() => "");
    check("the changes block was made and is shown", (await blockOf(changes))?.kind === "changes" && (await workspace()).activeBlockId === changes);
    check("it lists what changed in its folder, by group: documents and settings first", await until(async () => (await listedPaths()) === "README.md,.env,settings.json,player.gd,debug.log", 10000), await listedPaths());
    check("the groups are in that order", (await page.locator(".change-group").evaluateAll((g) => g.map((x) => x.dataset.group))).join() === "docs,config,code,other");
    check("what changed outside its folder is not listed", (await changeRow("../top.txt").count()) === 0 && !(await listedPaths()).includes("top.txt"));
    check("the side list says how many files changed", (await count()) === "5", await count());
    check("each says how it changed", (await changeRow("settings.json").locator(".change-kind").innerText()) === "刪除" && (await changeRow("debug.log").locator(".change-kind").innerText()) === "未追蹤" && (await changeRow("player.gd").locator(".change-lines").innerText()) === "+1 −1");
    check("a new file not yet in the repository shows its size", (await changeRow("debug.log").locator(".change-size").innerText()) === "2.0 KB", await changeRow("debug.log").innerText());
    check("a name that may hold secrets is marked", (await changeRow(".env").locator(".mark.is-sensitive").count()) === 1 && (await changeRow("player.gd").locator(".mark").count()) === 0);
    check("before anything was seen, nothing is new", (await page.locator(".mark.is-new").count()) === 0);

    await changeRow("player.gd").click();
    check("a file's differences are shown, lines added and removed apart", await until(async () => (await page.locator(".diff-add .diff-text").allInnerTexts()).some((t) => t.includes("var speed = 200")) && (await page.locator(".diff-del .diff-text").allInnerTexts()).some((t) => t.includes("var speed = 100")), 6000));
    await shot("22-changes");
    await changeRow(".env").click();
    check("a file that may hold secrets is covered at first", await appears(page.locator(".preview .placeholder:has-text('內容先遮住了')")) && (await page.locator(".diff").count()) === 0);
    await shot("22b-changes-covered");
    await page.locator(".preview button:has-text('顯示內容')").click();
    check("and shown when asked", await until(async () => (await page.locator(".diff-add .diff-text").allInnerTexts()).some((t) => t.includes("KEY=abc123")), 6000));
    await changeRow("README.md").click();
    await changeRow(".env").click();
    check("and covered again the next time it is opened", await appears(page.locator(".preview .placeholder:has-text('內容先遮住了')")));

    await changeRow("README.md").click();
    await until(() => page.locator(".diff-add").first().isVisible(), 6000);
    writeFileSync(join(gameDir, "README.md"), "# game\n\nMove with the stick.\nJump with A.\n");
    check("the differences on screen follow the file", await until(async () => (await page.locator(".diff-add .diff-text").allInnerTexts()).some((t) => t.includes("Jump with A.")), 8000));

    await page.locator(".block-header button:has-text('都看過了')").click();
    const seenFile = join(configDir, "changes-seen", `${changes}.json`);
    check("seeing everything is kept with Flurry's settings, not in the project", await until(() => existsSync(seenFile), 4000) && !readdirSync(gameDir).some((f) => f.includes("seen")));
    check("and it says so beside the button, with when", await until(async () => /^已記下 \d\d:\d\d$/.test((await page.locator(".seen-at").innerText()).trim()), 3000) && typeof JSON.parse(readFileSync(seenFile, "utf8")).at === "number", await page.locator(".seen-at").innerText().catch(() => "none"));
    await sleep(300);
    writeFileSync(join(gameDir, "player.gd"), "extends Node\nvar speed = 300\n");
    check("a file changed after that is marked as new, and only that one", await until(async () => (await changeRow("player.gd").locator(".mark.is-new").count()) === 1, 8000) && (await page.locator(".mark.is-new").count()) === 1);

    // Giving paths to an agent: typed into its input, Enter left to the user.
    await openBlock(claude);
    await page.locator(".terminal-view").click();
    await page.keyboard.type("raw");
    await page.keyboard.press("Enter");
    await shows(claude, "RAW on");
    await openBlock(changes);
    await appears(changeRow("debug.log"));
    await changeRow("debug.log").locator(".change-pick").check();
    await changeRow(".env").locator(".change-pick").check();
    check("choosing files offers to give them to an agent", await appears(page.locator(".send-bar:has-text('已選 2 個檔案')")));
    await page.locator('.send-bar select[aria-label="送給"]').selectOption(claude);
    await page.locator('.send-bar input[aria-label="要說的話"]').fill("do-not-commit");
    await page.locator(".send-bar button[type='submit']").click();
    const typed = async () => (await termText(claude)).split("RAW on").pop();
    check("the paths and the words reach the agent's input", await until(async () => {
      const t = (await typed()).replace(/\s/g, "");
      return t.includes("debug.log") && t.includes(".env") && t.includes("do-not-commit");
    }, 8000), await typed());
    // Escaped backslashes of the paths ("\\repo") are not a line's end, nor where the terminal wraps.
    check("and nothing is sent off for the user", !/\\r|\\n/.test((await typed()).replace(/\s/g, "").replace(/\\\\/g, "")), await typed());
    check("it says where they went, and the choice is let go", (await appears(page.locator(".annotate-said:has-text('已送到 claude-1')"))) && (await page.locator(".send-bar").count()) === 0);
    check("what a whiteboard and a screenshot remember of giving is left as it was", (await remembered()) === givingBefore, `${await remembered()} / ${givingBefore}`);
    await openBlock(claude);
    await page.locator(".terminal-view").click();
    await page.keyboard.press("Control+d");
    await shows(claude, "RAW off");

    // On a monitoring board it is only looked at.
    await page.locator('.project-head:has-text("Tools")').hover();
    await page.locator('button[aria-label="在「Tools」新增工作區塊"]').click();
    await modal().locator('.kind-option:has-text("監控板")').click();
    await fillBlock({ name: "watch-changes" });
    await modal().locator('button[type="submit"]').click();
    await noModal();
    const watchBoard = await blockId("watch-changes");
    await page.locator(".block-header button:has-text('加入區塊')").first().click();
    await menuItem("加入「changes」").click();
    const boardPane = pane(changes);
    check("on a monitoring board its list is shown", await until(async () => (await boardPane.locator(".change-row").count()) === 5, 8000));
    check("but files cannot be chosen to give, nor everything marked as seen", (await boardPane.locator(".change-pick").count()) === 0 && (await boardPane.locator("button:has-text('都看過了')").count()) === 0);
    await boardPane.locator('.change-row[data-path="player.gd"]').click();
    check("its differences can still be looked at", await until(() => boardPane.locator(".diff-add").first().isVisible(), 6000));
    await shot("22c-changes-board");
    await row(watchBoard).click({ button: "right" });
    await menuItem("刪除").click();
    await modal().locator("button.danger").click();
    await noModal();

    // Committing changes nothing in the folder: the list empties all the same.
    await openBlock(changes);
    git("add", "-A");
    git("commit", "-q", "-m", "second");
    check("after a commit the list empties, though the block's folder is a subfolder", await appears(page.locator(".placeholder:has-text('目前是乾淨的')"), 10000));
    check("and the side list no longer counts any", await until(async () => (await row(changes).locator(".block-count").count()) === 0, 4000));
    await shot("22d-changes-clean");

    // A folder in no repository says so, and shows nothing of Flurry's own.
    await page.locator(".block-header button:has-text('設定')").click();
    await fillBlock({ cwd: plainDir });
    await modal().locator('button[type="submit"]').click();
    await noModal();
    check("a folder in no repository says why there is no list", await appears(page.locator(".placeholder:has-text('不在 Git 版本庫裡')"), 10000));
    check("the backend gives no differences for a path outside the folder", (await fails("changes_diff", { blockId: changes, path: "../x", from: null })) === "io");
    check("nor for a block that is not a changes block", (await fails("changes_diff", { blockId: agent, path: "a", from: null })) === "invalid");

    await row(changes).click({ button: "right" });
    await menuItem("刪除").click();
    await modal().locator("button.danger").click();
    await noModal();
    check("deleting the block deletes what was kept for it", await until(() => !existsSync(seenFile), 4000) && (await blockId("changes")) === undefined);
  }

  // === System prompts =======================================================
  {
    const promptsDir = join(configDir, "prompts");
    const promptFile = (name) => join(promptsDir, `${name}.md`);
    const nameBox = () => modal().locator(".prompt-editor input");
    const textBox = () => modal().locator(".prompt-editor textarea");
    const savePrompt = async () => {
      await modal().locator(".prompt-editor button[type='submit']").click();
      return appears(modal().locator(".prompt-actions :text-is('已儲存')"));
    };
    const item = (name) => modal().locator(`.prompt-item:has(.prompt-name:text-is("${name}"))`);
    const closePrompts = () => modal().locator(".prompts-close").click();
    const news = (text) => page.locator(`.block-header ~ .banner:has-text("${text}")`);

    // From setting up a block: there is none yet, so one is made first.
    await page.locator(`.project-head:has-text("遊戲開發")`).hover();
    await page.locator(`button[aria-label="在「遊戲開發」新增工作區塊"]`).click();
    await fillBlock({ cwd: projA, name: "prompted", command: "codex" });
    check("only Claude Code is offered a system prompt", (await modal().locator("text=系統提示詞").count()) === 0);
    await fillBlock({ command: "claude --append-system-prompt mine" });
    check("a command that brings its own counts", await appears(modal().locator("text=啟動指令裡已經自己帶了系統提示詞")));
    await fillBlock({ command: "claude" });
    check("with none made yet it says so", await appears(modal().locator("text=清單是空的")));
    await modal().locator(".prompt-none button").click();
    await modal().locator(".prompt-new").click();
    await nameBox().fill("小步 A&B 100%");
    check("a prompt without text cannot be saved", await modal().locator(".prompt-editor button[type='submit']").isDisabled());
    await textBox().fill("一次只改一件事\n改完先測試");
    check("a prompt is saved", await savePrompt(), await modal().innerText());
    check("as a Markdown file of its own beside the settings", readFileSync(promptFile("小步 A&B 100%"), "utf8") === "一次只改一件事\n改完先測試");
    await shot("24-prompts");
    await closePrompts();
    check("back at the block, what was typed is still there and the new prompt is chosen", (await modal().locator("label.field:has-text('名稱') input").inputValue()) === "prompted" && (await modal().locator("#block-prompt").inputValue()) === "小步 A&B 100%");
    check("the whole of it can be read", (await modal().locator(".prompt-preview").innerText()).includes("改完先測試"));
    await shot("24b-prompt-field");
    await modal().locator('button[type="submit"]').click();
    await noModal();
    const prompted = await blockId("prompted");
    const tell = async (line) => invoke("session_write", { id: (await invoke("session_list")).find((s) => s.blockId === prompted && s.running).id, data: `${line}\r` });
    const restartIt = async (button) => {
      const was = (await invoke("session_list")).find((s) => s.blockId === prompted)?.id;
      await button.click();
      const ok = modal().locator("button.danger");
      if (await appears(ok, 1500)) await ok.click();
      await noModal();
      return until(async () => {
        const now = (await invoke("session_list")).find((s) => s.blockId === prompted);
        return now && now.running && now.id !== was && (await termText(prompted)).includes("FAKE-AGENT ready");
      }, 15000);
    };
    check("the agent is started with the prompt", await shows(prompted, "prompt:一次只改一件事/改完先測試"), await termText(prompted));
    check("and with Flurry's hooks", (await termText(prompted)).includes("hooks=yes"));
    check("the command is shown as written", (await invoke("session_list")).find((s) => s.blockId === prompted).command === "claude" && (await page.locator(".meta-command").innerText()) === "claude");
    check("the heading names the prompt", (await page.locator(".prompt-chip").innerText()) === "小步 A&B 100%");
    check("a conversation that goes by it has no notice", (await page.locator(".block-view > .banner").count()) === 0, await page.locator(".block-view").innerText());
    check("nothing is left in the project", !readdirSync(projA).some((f) => f.endsWith(".md")), readdirSync(projA).join());
    await tell("hook SessionStart");
    await until(async () => Boolean((await blockOf(prompted)).resume), 6000);

    // Changed and renamed from the list's own door.
    await page.locator(".prompts-button").click();
    check("the list says how many blocks use it", (await item("小步 A&B 100%").innerText()).includes("1 個區塊"));
    await item("小步 A&B 100%").click();
    await nameBox().fill("小步");
    await textBox().fill("一次只改一件事\n等我同意才提交");
    await page.keyboard.press("Escape");
    check("leaving with changes not saved asks first", await appears(modal().locator(".prompt-question:has-text('還沒儲存')")));
    await shot("24c-prompt-unsaved");
    await modal().locator(".prompt-question button:has-text('取消')").click();
    check("and keeps them when told not to", (await nameBox().inputValue()) === "小步");
    check("it is saved under its new name", (await savePrompt()) && existsSync(promptFile("小步")) && !existsSync(promptFile("小步 A&B 100%")));
    check("the block follows", (await blockOf(prompted)).prompt === "小步");
    // Another program changes it while it is open here.
    writeFileSync(promptFile("小步"), "外面改的");
    await textBox().fill("這裡改的");
    await modal().locator(".prompt-editor button[type='submit']").click();
    check("one changed elsewhere is not written over unasked", (await appears(modal().locator(".form-error:has-text('在別的地方被改過')"))) && readFileSync(promptFile("小步"), "utf8") === "外面改的");
    check("saving again is the answer", (await savePrompt()) && readFileSync(promptFile("小步"), "utf8") === "這裡改的");
    await closePrompts();
    await noModal();
    check("the running block says the prompt has changed", await appears(news("系統提示詞已更新，開新對話後生效")));
    await shot("24d-prompt-changed");

    // Gone on with, the conversation still goes by what it began with.
    await tell("quit");
    const goOnIt = page.locator(".banner button:has-text('接續上次對話')");
    await appears(goOnIt);
    check("going on starts it with the prompt too", (await restartIt(goOnIt)) && (await shows(prompted, "prompt:這裡改的")) && (await termText(prompted)).includes("--resume"), await termText(prompted));
    check("and says the conversation goes by the old one", await appears(news("還照著它開始時的系統提示詞")));
    await tell('hook SessionStart {"source":"compact"}');
    check("until it is compacted", await until(async () => (await news("還照著它開始時的系統提示詞").count()) === 0, 6000));
    writeFileSync(promptFile("小步"), "第三版");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    check("a change made with another program is noticed on coming back", await appears(news("系統提示詞已更新")));
    check("a new conversation goes by the new text", (await restartIt(page.locator(".banner button:has-text('開新對話')"))) && (await shows(prompted, "prompt:第三版")) && (await until(async () => (await page.locator(".block-view > .banner").count()) === 0, 4000)));

    // Deleted: never left out in silence.
    await page.locator(".prompts-button").click();
    await item("小步").click();
    await modal().locator(".prompt-delete").click();
    check("deleting names the blocks that use it", await appears(modal().locator(".prompt-question li:has-text('Second Space › prompted')")), await modal().innerText());
    await shot("24e-prompt-delete");
    await modal().locator(".prompt-question button.danger").click();
    check("it is gone", await until(() => !existsSync(promptFile("小步")), 5000));
    await closePrompts();
    await noModal();
    await tell("quit");
    await appears(page.locator(".banner:has-text('程式已結束')"));
    await page.locator(".banner button:has-text('重新啟動')").click();
    check("a block whose prompt is gone does not start, and says why", await appears(page.locator(".placeholder:has-text('找不到系統提示詞「小步」')")));
    await shot("24f-prompt-gone");
    check("it can be started without, this once", (await restartIt(page.locator("button:has-text('這次不帶提示詞')"))) && !(await termText(prompted)).includes("prompt:") && (await blockOf(prompted)).prompt === "小步", await termText(prompted));
    await page.locator(".block-header button:has-text('設定')").click();
    check("its settings ask for another", await appears(modal().locator(".notice:has-text('找不到這份系統提示詞')")));
    await modal().locator("#block-prompt").selectOption("");
    await modal().locator('button[type="submit"]').click();
    await noModal();
    check("none is none", (await blockOf(prompted)).prompt === "" && (await page.locator(".prompt-chip").count()) === 0);
    check("a name cannot reach outside the folder", (await fails("prompt_delete", { name: "../flurry" })) === "invalid" && (await fails("prompt_save", { original: null, name: "..\\x", text: "x", expected: null })) === "invalid");

    await row(prompted).click({ button: "right" });
    await menuItem("刪除").click();
    await modal().locator("button.danger").click();
    await noModal();
    check("deleting the block deletes the copy it was started with", await until(() => !existsSync(join(configDir, "prompts-in-use", `${prompted}.md`)), 4000));
  }

  // === Deleting ============================================================
  await row(shell).click({ button: "right" });
  await page.locator(".menu button:has-text('刪除')").click();
  check("deleting a running block says its program will end", await appears(modal().locator("text=有 1 個執行中的程式會被結束")));
  await modal().locator("button.danger").click();
  await noModal();
  check("the block is gone", (await blockId("shell")) === undefined);
  check("and its program was ended", await until(async () => !(await invoke("session_list")).some((s) => s.blockId === shell), 6000));

  // === Closing the window ==================================================
  requestClose();
  check("closing with programs running asks first", await until(() => modal().locator("text=個程式還在執行").isVisible(), 6000));
  check("and names them with their workspace", await modal().locator("text=› extra").isVisible());
  await shot("08-close-confirm");
  await modal().locator("button:has-text('取消')").click();
  await sleep(800);
  check("cancelling keeps the window and the programs", !exited() && (await invoke("session_list")).filter((s) => s.running).length === 3);

  // A block whose folder disappears, for after the restart.
  await addBlock("遊戲開發", { cwd: gone, name: "lost", command: "" });
  await noModal();
  const lost = await blockId("lost");
  await until(async () => (await termText(lost)).length > 0, 20000);
  await openBlock(extra);
  const before = await layout();

  requestClose();
  await until(() => modal().locator("button.danger").isVisible(), 6000);
  await modal().locator("button.danger").click();
  check("confirming closes Flurry", await until(exited, 10000));
  await stopApp();

  // === Starting again ======================================================
  rmSync(gone, { recursive: true, force: true });
  await startApp();
  check("everything is where it was", (await layout()) === before && (await workspace()).activeBlockId === extra, await layout());
  check("the block last shown is on screen, not started", await notStarted());
  await sleep(1500);
  check("nothing is started by opening Flurry", (await invoke("session_list")).length === 0);
  check("every block shows as not started", (await rowState(extra)) === "idle" && (await rowState(agent)) === "idle" && (await rowState(lost)) === "idle");
  await shot("09-restarted");
  await openBlock(agent);
  await notStarted();
  // How to go on with its last conversation is written out, to read or copy.
  const resumeKept = (await blockOf(agent)).resume;
  check("a block not started shows the command that goes on with its last conversation", /^claude --resume [0-9a-f-]{36}$/.test(resumeKept) && (await page.locator(".resume-line code").innerText()) === resumeKept, resumeKept);
  await page.evaluate(() => {
    window.__copiedText = [];
    navigator.clipboard.writeText = async (text) => void window.__copiedText.push(text);
  });
  await page.locator(".resume-line button").click();
  check("and copies it when asked", await until(async () => (await page.evaluate(() => window.__copiedText.join())) === resumeKept, 3000) && (await appears(page.locator(".resume-line button:has-text('已複製')"))));
  await shot("09b-resume-line");
  await openBlock(extra);
  check("a block shows it only when it has such a conversation", (await notStarted()) && Boolean((await blockOf(extra)).resume) === ((await page.locator(".resume-line").count()) === 1));
  await sleep(1200);
  check("nor by going from block to block", (await invoke("session_list")).length === 0);
  await startShown();
  check("a block starts when asked", await shows(extra, "FAKE-AGENT ready"));
  const sessions = await invoke("session_list");
  check("and only that one", sessions.length === 1 && sessions[0].blockId === extra, JSON.stringify(sessions));

  await openBlock(lost);
  await startShown();
  check("a block whose folder is gone says so", await until(() => page.locator(".placeholder:has-text('找不到啟動目錄')").isVisible(), 6000));
  await shot("10-missing-folder");
  mkdirSync(gone, { recursive: true });
  await page.locator(".placeholder button:has-text('重試')").click();
  check("once the folder is back, retrying starts it", await until(async () => (await termText(lost)).length > 0, 20000));

  await openBlock(files);
  check("a directory block shows its folder again after a restart", await treeIs("assets,docs,empty,img,src,.env,data.bin,README.md"), await treeNames());
  check("and still starts no program", !(await invoke("session_list")).some((s) => s.blockId === files));

  const ideasBefore = boardText("ideas.excalidraw");
  await openBlock(ideas);
  check("a whiteboard shows its drawing again after a restart", await canvasUp());
  await sleep(1500);
  check("and opening it changes nothing in the file", boardText("ideas.excalidraw") === ideasBefore);
  await openBlock(desk);
  check("a windows block is as it was left", JSON.stringify(await deskBlock()) === deskBefore && (await until(async () => (await page.locator(".pane").count()) === 3, 6000)));
  check("its programs are not started by showing it", await appears(pane(agent).locator(".placeholder:has-text('尚未啟動')")) && !(await invoke("session_list")).some((s) => s.blockId === agent));
  check("nor can they be started from the board", !(await pane(agent).locator("button:has-text('啟動')").first().isVisible()));
  await pane(agent).locator(".pane-alone").click();
  await until(async () => (await workspace()).activeBlockId === agent, 5000);
  await startShown();
  check("they are started from their own view", await shows(agent, "FAKE-AGENT ready"));
  await openBlock(desk);
  check("and are then watched on the board", await until(() => pane(agent).locator(".terminal-host").isVisible(), 6000));
  await shot("19c-board-restarted");
  check("Flurry fetched nothing from the network", outside.length === 0, outside.slice(0, 5).join("\n      "));

  // A second launch brings this window forward instead of opening another.
  const second = spawn(exe, [], { env, stdio: "ignore" });
  const secondDone = await until(() => second.exitCode !== null, 15000);
  if (!secondDone) second.kill();
  check("a second launch ends by itself", secondDone);
  check("and the first is still there", !exited());

  // With nothing running, closing does not ask.
  for (const s of await invoke("session_list")) await invoke("session_kill", { id: s.id });
  await until(async () => (await invoke("session_list")).every((s) => !s.running), 8000);
  requestClose();
  check("with nothing running, closing does not ask", await until(exited, 10000));
  await stopApp();

  // === Settings that cannot be read =======================================
  const file = join(configDir, "flurry.json");
  const good = readFileSync(file, "utf8");
  check("the settings file holds the setup", JSON.parse(good).workspaces.length === 2);
  check("no temporary file is left beside it", !readdirSync(configDir).some((f) => f.includes("tmp")));
  writeFileSync(file, "{ this is not json");
  await startApp();
  check("unreadable settings are reported", await appears(page.locator(".banner:has-text('無法讀取')")));
  const kept = readdirSync(configDir).find((f) => f.startsWith("flurry.unreadable-"));
  check("and kept aside untouched", Boolean(kept) && readFileSync(join(configDir, kept), "utf8") === "{ this is not json");
  await shot("11-unreadable");
  await stopApp();
} catch (e) {
  check("the run finished", false, e?.stack ?? String(e));
  await page?.screenshot({ path: join(shots, "failure.png") }).catch(() => {});
} finally {
  await stopApp().catch(() => {});
  if (vite) vite.kill();
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
