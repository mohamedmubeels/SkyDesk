// Run the production main process, preload, renderers and IPC in a disposable profile.
// Only non-input local commands are used. No desktop images or audio leave the machine.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { app, BrowserWindow, desktopCapturer, nativeImage, safeStorage } = require("electron");
// The missing-key test must stay offline even on a configured developer machine.
for (const name of ["GEMINI_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GOOGLE_API_KEY"]) {
  delete process.env[name];
}
const started = performance.now();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "skydesk-smoke-"));
app.setPath("userData", profile);
app.setPath("sessionData", profile);
for (const name of ["documents", "desktop"]) {
  const dir = path.join(profile, name);
  fs.mkdirSync(dir);
  app.setPath(name, dir);
}
fs.writeFileSync(path.join(profile, "skydesk-settings.json"), JSON.stringify({
  provider: "offline", hotkey: "CommandOrControl+Alt+F12",
}));
delete process.env.VITE_DEV_SERVER_URL;
const errors = [];
app.on("browser-window-created", () => console.log("Created window", Math.round(performance.now() - started)));
app.on("child-process-gone", (_, details) => console.error("Child failed", details.type, details.reason));
app.on("web-contents-created", (_, wc) => wc.on("did-start-navigation", () => console.log("Navigation started")));

app.on("web-contents-created", (_, contents) => {
  contents.on("render-process-gone", (_, details) => errors.push(details.reason));
  contents.on("did-fail-load", (_, code, reason) => errors.push(code + " " + reason));
  contents.on("did-finish-load", () => console.log("Loaded", contents.getURL(), Math.round(performance.now() - started), "ms"));
  contents.on("preload-error", (_, file, error) => errors.push(file + " " + error.message));
  contents.on("console-message", (details) => {
    if (details.level === "error") errors.push(details.message);
  });
});
const packaged = process.argv.includes("--packaged");
const root = path.join(__dirname, "..");
const appRoot = packaged ? path.join(root, "release", "win-unpacked", "resources", "app.asar") : root;
if (packaged) {
  // Check the exact compiled code in the distribution before exercising it.
  for (const dir of ["dist", "dist-electron"]) {
    for (const entry of fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.relative(root, path.join(entry.parentPath, entry.name));
      assert.ok(fs.readFileSync(path.join(root, file)).equals(fs.readFileSync(path.join(appRoot, file))), file);
    }
  }
  for (const dep of ["@modelcontextprotocol/server-filesystem/dist/index.js", "tesseract-wasm", "@tesseract.js-data/eng", "koffi"]) {
    assert.ok(fs.existsSync(path.join(appRoot + ".unpacked", "node_modules", dep)), "Missing " + dep);
  }
  console.log("PASS packaged main, preload and UI match this build. Runtime files present.");
}
// Simulate a hardware takeover at the driver boundary without moving the user's cursor.
const nativeDriver = require(path.join(appRoot, "dist-electron/core/win32-driver.js"));
const createDriver = nativeDriver.createWin32Driver;
let takeoverCount = 0;
nativeDriver.createWin32Driver = () => ({
  ...createDriver(),
  async glideTo() {
    takeoverCount++;
    throw new Error("Paused · You moved the mouse");
  },
});
require(path.join(appRoot, "dist-electron", "main.js"));

async function until(fn, message, timeout = 75000) {
  const deadline = performance.now() + timeout;
  do {
    const result = await fn();
    if (result) return result;
    await delay(25);
  } while (performance.now() < deadline);
  throw new Error(message + " " + errors.join(" | "));
}

async function smoke() {
  await app.whenReady();
  const page = (name) => until(() => BrowserWindow.getAllWindows().find((win) =>
    win.webContents.getURL().endsWith("/" + name + ".html") && !win.webContents.isLoading()), name + " did not load");
  const bar = await page("bar");
  if (packaged) assert.match(bar.webContents.getURL(), /app\.asar\/dist\/bar\.html$/);
  const run = (code) => bar.webContents.executeJavaScript(code);
  const api = (expr) => run("window.skydeskBar." + expr);
  await until(() => run("!!document.querySelector('.command-input') && !!window.skydeskBar"), "Missing command field or preload");
  const first = performance.now();
  await api("sendTextCommand('help')");
  const helpMs = performance.now() - first;
  console.log("Startup to renderer ready", Math.round(first - started), "ms. First help IPC", helpMs.toFixed(1), "ms");
  assert.match((await api("getStatus()")).reply, /Local commands/);
  assert.equal((await api("getSettings()")).provider, "offline");
  const overlay = await page("overlay");
  assert.equal(await overlay.webContents.executeJavaScript("!!window.skydeskOverlay && !window.skydeskBar"), true);
  assert.equal(await run("!!window.skydeskOverlay"), false);
  await api("sendTextCommand('label Smoke test')");
  await until(() => overlay.webContents.executeJavaScript("document.body.innerText.includes('Smoke test')"), "Overlay failed");
  await api("sendTextCommand('clear')");
  await until(() => overlay.webContents.executeJavaScript("!document.body.innerText.includes('Smoke test')"), "Overlay not cleared");
  const history = await api("getHistory()");
  assert.deepEqual(history.map(h => h.role), ["user", "assistant", "user", "assistant", "user", "assistant"]);
  await api("clearHistory()");
  assert.equal((await api("getHistory()")).length, 0);
  // Exercise real routing and approval without navigating the user's browser.
  const { shell } = require("electron");
  const originalOpen = shell.openExternal;
  const opened = [];
  shell.openExternal = async url => { opened.push(url); };
  try {
    for (const [command, url] of [["Open Gemini.", "https://gemini.google.com/"], ["open YouTube", "https://www.youtube.com/"]]) {
      const pending = api("sendTextCommand(" + JSON.stringify(command) + ")");
      await until(() => run("!!document.querySelector('.approval-actions .btn-primary')"), "Missing URL approval");
      assert.equal((await api("getStatus()")).approval.summary, "Launch " + url);
      assert.deepEqual(opened, []);
      await run("document.querySelector('.approval-actions .btn-primary').click()");
      await pending;
      assert.deepEqual(opened.splice(0), [url]);
      await api("stopExecution()");
    }
    console.log("PASS Gemini and YouTube approval and exact URL dispatch with browser launch stubbed");
  } finally {
    shell.openExternal = originalOpen;
    await api("clearHistory()");
  }
  await api("stopExecution()");
  assert.equal((await api("getStatus()")).mode, "idle");
  await until(async () => (await api("getPlugins()")).some(p => p.id === "mcp-filesystem" && p.connected), "MCP connection failed");
  if (process.platform === "win32") {
    const { createWin32Driver } = require(path.join(appRoot, "dist-electron/core/win32-driver.js"));
    const driver = createWin32Driver();
    assert.ok(driver.virtualScreenBounds().width > 1 && Number.isFinite(driver.cursorPos().x));
  }
  const { LocalOcrEngine } = require(path.join(appRoot, "dist-electron/core/ocr.js"));
  const ocr = new LocalOcrEngine();
  try {
    const sample = nativeImage.createFromDataURL(await run(`(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 520;
      canvas.height = 140;
      const context = canvas.getContext("2d");
      context.fillStyle = "white";
      context.fillRect(0, 0, 520, 140);
      context.fillStyle = "black";
      context.font = "54px Arial";
      context.fillText("Save Changes", 65, 85);
      return canvas.toDataURL();
    })()`));
    const label = await ocr.findLabelNormalized(sample.toBitmap(), 520, 140, "Save Changes", { isBgra: true });
    assert.ok(label && label.x > 250 && label.x < 750, "OCR label not found at expected location");
    console.log("PASS native bounds, cursor position and offline English OCR");
  } finally {
    await ocr.destroy();
  }
  // Start, stop and replace a request through the real renderer and IPC.
  // Use only a synthetic image and a server bound to the loopback interface.
  const fixture = nativeImage.createFromPath(path.join(appRoot, "build/icon.png"));
  assert.ok(!fixture.isEmpty());
  const originalSources = desktopCapturer.getSources;
  desktopCapturer.getSources = async () => [{ thumbnail: fixture, display_id: "", id: "fixture" }];
  const received = [];
  const fixtureFile = path.join(profile, "documents", "test.txt");
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    received.push(parsed);
    if (parsed.messages.at(-1).content === "hold this task") return;
    res.writeHead(200, { "Content-Type": "application/json" });
    const task = parsed.messages[1].content;
    const steps = parsed.messages.filter(m => m.role === "tool").length;
    let tool;
    if (task === "multi step test" && steps < 2) {
      tool = { name: "desktop_clear_overlay", arguments: {} };
    } else if (task === "multi step test" && steps === 2) {
      return; // Keep step 3 pending until Stop.
    } else if (task === "takeover test" && steps < 2) {
      tool = { name: "desktop_move", arguments: { x: 500, y: 500 } };
    } else if (task === "file approval test" && steps === 0) {
      tool = {
        name: parsed.tools.find(t => t.function.name.endsWith("__write_file"))?.function.name,
        arguments: { path: fixtureFile, content: "fixture" },
      };
    }
    const message = tool
      ? { role: "assistant", content: "", tool_calls: [{ function: tool }] }
      : { role: "assistant", content: "Fixture completed" };
    res.end(JSON.stringify({ message }));
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const settings = await api("saveSettings(" + JSON.stringify({
      provider: "ollama", ollamaUrl: "http://127.0.0.1:" + server.address().port,
      customInstructions: "Use Outlook", actionSpeed: "fast",
    }) + ")");
    assert.equal(settings.actionSpeed, "fast");
    const input = async (value, submit = true) => run(`(() => {
      const field = document.querySelector('.command-input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
      if (${submit}) field.form.requestSubmit();
    })()`);
    await input("hold this task");
    await until(() => received.length === 1, "Ollama request never started", 8000);
    assert.match(received[0].messages[0].content, /Use Outlook/);
    assert.ok(received[0].messages.at(-1).images?.length);
    assert.ok(await run("!!document.querySelector('.task-progress')"));
    await input("revised instruction");
    await until(async () => (await api("getStatus()")).reply === "Fixture completed", "Steering failed", 8000);
    assert.equal(received.length, 2);
    await input("hold this task");
    await until(() => received.length === 3, "Third command never started", 8000);
    await input("keep this draft", false);
    await run("document.querySelector('.stop-btn').click()");
    await until(async () => (await api("getStatus()")).mode === "idle", "Stop failed", 4000);
    assert.equal(await run("document.querySelector('.command-input').value"), "keep this draft");
    await input("multi step test");
    await until(() => received.length === 6, "Tool loop failed", 10000);
    assert.equal(received[5].messages.filter(m => m.role === "tool").length, 2);
    assert.equal(received[5].messages.filter(m => m.images?.length).length, 1);
    assert.equal((await api("getStatus()")).mode, "working");
    assert.ok(await run("!!document.querySelector('.task-progress') && !!document.querySelector('.stop-btn')"));
    await api("stopExecution()");
    for (const allow of [false, true]) {
      await input("file approval test");
      const selector = ".approval-actions " + (allow ? ".btn-primary" : ".btn-secondary");
      await until(() => run("!!document.querySelector('" + selector + "')"), "Missing file approval", 8000);
      assert.equal(fs.existsSync(fixtureFile), false);
      await run("document.querySelector('" + selector + "').click()");
      await until(async () => (await api("getStatus()")).mode === (allow ? "done" : "idle"), "Approval resolution failed", 8000);
      assert.equal(fs.existsSync(fixtureFile), allow);
    }
    assert.equal(fs.readFileSync(fixtureFile, "utf8"), "fixture");
    assert.equal(received.length, 9);
    console.log("PASS multi-step progress, frame pruning and real MCP write approval + denial in disposable profile");
    if (process.platform === "win32") {
      await api("sendTextCommand('takeover test')");
      assert.equal((await api("getStatus()")).mode, "paused");
      assert.equal(takeoverCount, 1);
      assert.equal(received.length, 10, "Provider must not get another turn after user takeover");
      console.log("PASS user takeover ends the entire task without retry");
    }
    await api("saveSettings({provider: 'gemini-live'})");
    await api("toggleMic(true)");
    await until(async () => (await api("getStatus()")).mode === "error", "Missing key was not handled", 3000);
    assert.equal((await api("getStatus()")).micActive, false);
    await api("stopExecution()");
    if (process.platform === "win32") {
      const marker = "local-test-" + require("node:crypto").randomUUID();
      assert.equal((await api("setApiKey('gemini'," + JSON.stringify(marker) + ")")).hasGeminiKey, true);
      const stored = fs.readFileSync(path.join(profile, "skydesk-secrets.json"), "utf8");
      assert.ok(!stored.includes(marker));
      assert.equal(safeStorage.decryptString(Buffer.from(JSON.parse(stored).gemini, "base64")), marker);
      assert.equal((await api("setApiKey('gemini', '')")).hasGeminiKey, false);
      console.log("PASS Windows DPAPI save, decrypt and remove in disposable profile");
    }
    await run("document.querySelector('.orb-handle').dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))");
    await until(() => run("!!document.querySelector('.is-collapsed-orb')"), "Collapse failed", 3000);
    await run("document.querySelector('.orb-handle').dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))");
    await until(() => run("!!document.querySelector('.command-input')"), "Expand failed", 3000);
    await api("resetBarPosition()");
    await api("hideToTray()");
    assert.equal(bar.isVisible(), false);
    console.log("PASS loopback vision, typed correction, Stop, draft, missing key, mini icon, reset and hide");
  } finally {
    desktopCapturer.getSources = originalSources;
    server.closeAllConnections();
    server.close();
  }
  assert.deepEqual(errors, []);
  console.log("PASS real Electron windows, IPC, local commands, annotation, history, Stop and MCP");
}

const timeout = setTimeout(() => app.exit(1), 150000);
smoke().catch(error => {
  console.error(error, errors);
  process.exitCode = 1;
}).finally(() => {
  clearTimeout(timeout);
  app.once("quit", () => {
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Chromium may hold a lock until exit. */ }
  });
  if (process.exitCode) app.exit(1);
  else app.quit();
});
