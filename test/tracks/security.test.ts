import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import Module from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { KeyVaultStore } from "../../electron/core/key-vault";
import { testProviderApiKey } from "../../electron/core/live-agent";
import {
  DANGEROUS_TYPED_RE,
  assessActionRisk,
  normalizeShellCommandForCheck,
  scrubSecrets,
} from "../../electron/core/policy";
import { IPC_CHANNELS } from "../../electron/shared/ipc";

test("policy blocks leading-caret, partial-quote, and caret+quote shell obfuscation across PowerShell, cmd, and POSIX shells", () => {
  const cases = [
    "powershell ^-enc SQBuAHYAbwBrAGUA",
    " ^rm -rf /tmp/demo",
    "cmd ^/c del C:\\temp\\demo.txt",
    "pwsh ^-Command \"Write-Host hi\"",
    'd"el" C:\\temp\\a.txt',
    'r"m" -rf /tmp/x',
    '^"del^" C:\\temp\\a.txt',
    '"^del" C:\\temp\\a.txt',
    '^"rm" -rf /tmp/x',
    '"^rm" -rf /tmp/x',
  ];
  for (const cmd of cases) {
    const norm = normalizeShellCommandForCheck(cmd);
    assert.equal(DANGEROUS_TYPED_RE.test(norm), true, `Expected DANGEROUS_TYPED_RE match for: ${norm}`);
    const risk = assessActionRisk({ type: "type", text: cmd }, { task: "run command" });
    assert.equal(risk.requiresApproval, true, `Expected approval gate for: ${cmd}`);
  }

  const benign = assessActionRisk({ type: "type", text: 'hello "friend"' }, { task: "run" });
  assert.equal(benign.requiresApproval, false);
});

test("scrubSecrets redacts URL hash fragments, OIDC tokens, query params, and hyphenated/camelCase keys", () => {
  const input = [
    "https://app.example.com/cb#access_token=opaque_hash_secret_123456&state=ok",
    "https://app.example.com/cb#token=another_hash_secret_987654",
    "https://app.example.com/cb#id_token=oidc_id_secret_112233&refresh_token=oidc_refresh_secret_445566",
    "https://api.example.com/v1?api_key=query_secret_value_abc",
    "x-goog-api-key: my_header_secret_token_999",
    '{"apiKey":"camel_secret_value_xyz","client_secret":"oauth_client_secret_value","idToken":"json_id_token_secret_777","refreshToken":"json_refresh_token_secret_888"}',
  ].join(" | ");

  const scrubbed = scrubSecrets(input);
  for (const leaked of [
    "opaque_hash_secret_123456",
    "another_hash_secret_987654",
    "oidc_id_secret_112233",
    "oidc_refresh_secret_445566",
    "query_secret_value_abc",
    "my_header_secret_token_999",
    "camel_secret_value_xyz",
    "oauth_client_secret_value",
    "json_id_token_secret_777",
    "json_refresh_token_secret_888",
  ]) {
    assert.equal(scrubbed.includes(leaked), false, `Secret leaked after scrubSecrets: ${leaked}`);
  }

  // Linear-time ReDoS regression guard on long non-matching prefix.
  const redosProbe = `api${"a".repeat(5000)}!`;
  const start = performance.now();
  const out = scrubSecrets(redosProbe);
  const elapsed = performance.now() - start;
  assert.equal(out, redosProbe);
  assert.ok(elapsed < 50, `scrubSecrets took ${elapsed.toFixed(2)}ms on ReDoS probe`);
});

test("testProviderApiKey rejects CRLF, control/format characters, and >512 char keys before network calls", async () => {
  let fetchCalled = 0;
  const failIfCalled = (async () => {
    fetchCalled += 1;
    throw new Error("fetchImpl must not be called for invalid keys");
  }) as typeof fetch;

  const badKeys = [
    "AIzaValidPrefix\r\nX-Injected: evil",
    "sk-valid\nInjected",
    "sk-valid\u0000nullbyte",
    "AIza\u200bZeroWidth",
    "A".repeat(513),
  ];

  for (const bad of badKeys) {
    const res = await testProviderApiKey("gemini", bad, "gemini-3.8-live", failIfCalled);
    assert.equal(res.ok, false);
    assert.match(res.message, /invalid characters|too long/i);
  }
  assert.equal(fetchCalled, 0);
});

test("KeyVaultStore blocks IPv6 IMDS, hex-normalized IPv4-mapped IPv6, and unspecified bind addresses in ollamaUrl", () => {
  const dir = mkdtempSync(join(tmpdir(), "skydesk-sec-vault-"));
  try {
    const kv = new KeyVaultStore(dir, {
      isEncryptionAvailable: () => true,
      encryptString: (v) => Buffer.from(v, "utf8"),
      decryptString: (b) => b.toString("utf8"),
    });

    const blockedUrls = [
      "https://[::ffff:169.254.169.254]/latest/meta-data",
      "https://[::ffff:a9fe:a9fe]/latest/meta-data",
      "https://[fd00:ec2::254]/latest/meta-data",
      "https://0.0.0.0:11434",
      "https://[::]:11434",
      "https://[::ffff:0.0.0.0]:11434",
      "https://[fe80::1]:11434",
      "https://169.254.169.254",
      "https://metadata.google.internal",
      "https://metadata.google.internal.",
    ];
    for (const url of blockedUrls) {
      assert.equal(kv.saveSettings({ ollamaUrl: url }).ollamaUrl, "http://127.0.0.1:11434", `Blocked URL escaped: ${url}`);
    }

    assert.equal(kv.saveSettings({ ollamaUrl: "http://127.0.0.1:11434" }).ollamaUrl, "http://127.0.0.1:11434");
    assert.equal(kv.saveSettings({ ollamaUrl: "https://ollama.internal.example:11434" }).ollamaUrl, "https://ollama.internal.example:11434");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HTML CSP, BAR_COMMAND 16KB payload bound, and Electron sandbox/isMainFrame permissions are enforced", async () => {
  const barHtml = readFileSync(join(process.cwd(), "bar.html"), "utf8");
  const overlayHtml = readFileSync(join(process.cwd(), "overlay.html"), "utf8");
  for (const html of [barHtml, overlayHtml]) {
    assert.match(html, /script-src 'self'/);
    assert.match(html, /object-src 'none'/);
    assert.match(html, /base-uri 'none'/);
  }

  // Verify BAR_COMMAND enforces >16384 character bound in main.ts and WindowManager enforces sandbox/contextIsolation/isMainFrame.
  const mainSrc = readFileSync(join(process.cwd(), "electron", "main.ts"), "utf8");
  assert.match(mainSrc, /IPC_CHANNELS\.BAR_COMMAND/);
  assert.match(mainSrc, /trimmed\.length\s*>\s*16_384/);
  assert.match(mainSrc, /Exceeds maximum|exceeds maximum allowed length \(16384 characters\)/i);
  assert.ok(IPC_CHANNELS.BAR_COMMAND);

  const handlers: {
    permCheck: ((wc: unknown, perm: string, origin: string, details?: { isMainFrame?: boolean }) => boolean) | null;
    permReq: ((wc: unknown, perm: string, cb: (ok: boolean) => void, details?: { isMainFrame?: boolean }) => void) | null;
  } = { permCheck: null, permReq: null };
  const createdOpts: Array<Record<string, unknown>> = [];
  let barWc: object | null = null;

  const moduleAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = moduleAny._load;
  moduleAny._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "electron") {
      class StubWin {
        webContents = {
          mainFrame: {},
          isDestroyed: () => false,
          send: () => {},
          on: () => {},
          once: () => {},
          setWindowOpenHandler: () => {},
        };
        constructor(opts: Record<string, unknown>) {
          createdOpts.push(opts);
          if (createdOpts.length === 2) barWc = this.webContents;
        }
        isDestroyed = () => false;
        isVisible = () => false;
        isFocused = () => false;
        show = () => {};
        showInactive = () => {};
        hide = () => {};
        destroy = () => {};
        getBounds = () => ({ x: 0, y: 0, width: 400, height: 100 });
        setBounds = () => {};
        setIgnoreMouseEvents = () => {};
        setAlwaysOnTop = () => {};
        setVisibleOnAllWorkspaces = () => {};
        setContentProtection = () => {};
        loadFile = async () => {};
        on = () => {};
        once = () => {};
      }
      class StubTray {
        setToolTip = () => {};
        setContextMenu = () => {};
        on = () => {};
        isDestroyed = () => false;
        destroy = () => {};
      }
      const disp = {
        id: 1,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        size: { width: 1920, height: 1080 },
        scaleFactor: 1,
      };
      return {
        BrowserWindow: StubWin,
        Tray: StubTray,
        Menu: { buildFromTemplate: () => ({}) },
        nativeTheme: { themeSource: "light" },
        nativeImage: { createFromPath: () => ({ isEmpty: () => true }), createEmpty: () => ({}) },
        desktopCapturer: { getSources: async () => [] },
        screen: {
          getPrimaryDisplay: () => disp,
          getAllDisplays: () => [disp],
          getDisplayMatching: () => disp,
          getDisplayNearestPoint: () => disp,
          on: () => {},
          removeListener: () => {},
        },
        globalShortcut: { register: () => true, unregister: () => {}, isRegistered: () => true },
        session: {
          defaultSession: {
            setDisplayMediaRequestHandler: () => {},
            setPermissionCheckHandler: (fn: typeof handlers.permCheck) => {
              handlers.permCheck = fn;
            },
            setPermissionRequestHandler: (fn: typeof handlers.permReq) => {
              handlers.permReq = fn;
            },
          },
        },
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };

  try {
    const wmPath = require.resolve("../../electron/windows/window-manager");
    delete require.cache[wmPath];
    const { WindowManager } = require(wmPath) as typeof import("../../electron/windows/window-manager");
    const wm = new WindowManager({
      onShowBar: () => {},
      onToggleListening: () => {},
      onStopAction: () => {},
      onEmergencyAbort: () => {},
      onQuit: () => {},
    });
    wm.createWindows(null, "CommandOrControl+Space", false);

    assert.equal(createdOpts.length, 2);
    for (const opts of createdOpts) {
      const wp = opts.webPreferences as { sandbox?: boolean; contextIsolation?: boolean };
      assert.equal(wp.sandbox, true);
      assert.equal(wp.contextIsolation, true);
    }

    assert.ok(handlers.permCheck && handlers.permReq && barWc);
    assert.equal(handlers.permCheck(barWc, "media", "file://", { isMainFrame: true }), true);
    assert.equal(handlers.permCheck(barWc, "media", "file://", { isMainFrame: false }), false);
    assert.equal(handlers.permCheck(barWc, "geolocation", "file://", { isMainFrame: true }), false);

    let allowedMain = false;
    handlers.permReq(barWc, "display-capture", (ok) => (allowedMain = ok), { isMainFrame: true });
    assert.equal(allowedMain, true);

    let allowedSubframe = true;
    handlers.permReq(barWc, "display-capture", (ok) => (allowedSubframe = ok), { isMainFrame: false });
    assert.equal(allowedSubframe, false);

    wm.dispose();
  } finally {
    moduleAny._load = origLoad;
  }
});
