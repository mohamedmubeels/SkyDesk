# SkyDesk (`skydesk-win`) — A-to-Z 9-Perspective Engineering Audit & Hardening Report

## 1. Executive Summary

SkyDesk (`skydesk-win`) is an Electron + React + TypeScript Windows desktop voice-and-vision assistant featuring a Light Frosted Liquid Glass floating command bar, a click-through visual Teach-Mode overlay, Windows native `koffi` Win32 input automation, a persistent `.NET UIAutomationClient` daemon, offline `tesseract-wasm` OCR, a bundled `@modelcontextprotocol/server-filesystem` MCP host, and multi-provider live voice/vision backends (Gemini Live `v1beta`, OpenAI Realtime, OpenRouter, Ollama, and Offline).

This report documents the end-to-end 9-perspective engineering audit—grounded in rigorous production engineering standards across Google, Meta, and Anthropic (reliability, fail-closed security, zero-allocation hot paths, clean architectural boundaries, and deterministic verification)—along with every concrete fix implemented, design invariants preserved, and the multi-track automated test and visual verification suite.

---

## 2. Preserved Features & Light Frosted Liquid Glass Design Invariants

All existing user-facing capabilities, security guarantees, and visual craft were preserved intact:

- **Live Voice & Vision Backends**:
  - Gemini Live pinned to `httpOptions: { apiVersion: "v1beta" }` (`electron/core/live-agent.ts:1058`) with `ThinkingLevel.LOW` (`live-agent.ts:1494`, never `MINIMAL`), `interactionStatus` handling (`live-agent.ts:1545-1647`), and `sessionResumption` / `goAway` auto-reconnect (`live-agent.ts:1514-1536`).
  - `testProviderApiKey` `nextPageToken` pagination up to 4 pages (`live-agent.ts:888-917`).
  - OpenAI Realtime WebSocket tool-turn coordination (`OpenAiToolTurnTracker`), OpenRouter, local Ollama vision loop, and Offline mode.
- **Identity, Activation & Hotkeys**:
  - Customizable Call/Wake Name (`sanitizeAssistantName`, `matchWakePhrase`).
  - `Shortcut Only` vs `Always-On Wake` (`voiceMode`, preserving legacy mirrored `alwaysOnMic` and `wakeWordEnabled` fields for backwards compatibility).
  - Custom Global Toggle Shortcut (`validateHotkeyAccelerator`) with non-destructive startup fallback.
- **Security & Screenshot Captureability**:
  - `hideFromCapture` remains `false` by default (`electron/core/key-vault.ts:51`, `electron/windows/window-manager.ts:152`) so Windows Snipping Tool / `Win+Shift+S` captures SkyDesk unless explicitly opted in (`setContentProtection(true)` only when enabled).
  - Windows DPAPI vault (`KeyVaultStore`) fails closed when DPAPI is unavailable or `skydesk-secrets.json` is malformed.
  - Deterministic `policy.ts` safety gates (`IsPassword` credential guard, subset chord matching, shell de-obfuscation, secret scrubbing before slicing).
  - `Esc Esc` active-only emergency stop (`WindowManager.armDoubleEscape`).
- **Light Frosted Liquid Glass Aesthetic & Tabbed Settings**:
  - Preserved `src/shared/tokens.css`, `src/bar/bar.css`, `src/overlay/overlay.css`, `BarApp.tsx`, and `OverlayApp.tsx` (milky pearl frosted glass, specular highlights `--color-specular`, `--color-specular-soft`, `--color-caustic`, opal voice wave palette `--color-mist-lavender` / `--color-mist-champagne` / `--color-mist-rose` / `--color-mist-silver`, `--scrollbar-track`, and `General` / `Models` / `Plugins` / `History` tabs).
- **Local Engines & Packaging**:
  - Offline `tesseract-wasm` + `@tesseract.js-data/eng` OCR (`LocalOcrEngine`), Win32 `koffi` driver + persistent UIA daemon (`win32-uia.ts`), bundled MCP filesystem stdio server (`McpPluginHost`, with `MCP_CONNECT_TIMEOUT_MS = 20_000` and `MCP_OP_TIMEOUT_MS = 20_000` for resilient startup/operations under load), and `asarUnpack` packaging dependencies (`zod`, `ws`, `@modelcontextprotocol`, `koffi`, `tesseract-wasm`).

---

## 3. Complete 9-Perspective Audit Findings & Resolutions

### Perspective 1: DSA (Algorithms, Data Structures, Complexity & Matching)

| ID | Severity | Location | Finding | Concrete Fix Implemented |
|---|---|---|---|---|
| **DSA-1** | Medium | `electron/core/win32-uia.ts:587-611` | `findControlAtPoint` previously used `matches.filter(...).sort(...)[0]`, performing an $O(K \log K)$ sort and temporary array allocation just to pick the smallest enclosing bounding box. | Replaced with a single-pass $O(N)$ minimum-area scan (`best`, `bestArea`) with zero intermediate array allocations or sorting. |
| **DSA-2** | Low | `electron/core/ocr.ts:245-336` | `matchTextLabel` allocated sliced/mapped arrays (`line.slice(...)`, `slice.map(...)`) inside nested candidate loops per OCR line. | Replaced with in-place index bounds and confidence summation inside `pushMatchRange(startIdx, endIdx, text)` without `.slice()` or `.map()` allocations. |
| **DSA-3** | Low | `electron/core/live-agent.ts:909-910, 971-986, 1009-1032` | `preConnectAudioBuf` used `Array.shift()` when capping at `MAX_PRECONNECT_AUDIO_CHUNKS = 90`, causing $O(N)$ element shifts on bursts. | Converted `preConnectAudioBuf` into an $O(1)$ bounded ring buffer (`preConnectAudioHead`) storing `{ data, sampleRate }` entries and flushing in exact FIFO order. |
| **DSA-4** | Pass | `electron/core/ocr.ts:42-82` | `isolateBrightUiText` uses an $O(W \cdot H)$ summed-area table (`Uint32Array`). At `MAX_PIXELS = 8,500,000`, maximum sum is $8.5\times10^6 \times 255 = 2.167\times10^9 < 2^{32}-1$, avoiding overflow. | Verified safe and locked down with summed-area contrast tests in `test/tracks/dsa.test.ts`. |

### Perspective 2: Architecture (Boundaries, IPC, Lifecycle & State Ownership)

| ID | Severity | Location | Finding | Concrete Fix Implemented |
|---|---|---|---|---|
| **ARCH-1** | **High** | `src/bar/BarApp.tsx:709-721`, `electron/shared/ipc.ts:47`, `electron/preload.ts:55-56`, `electron/main.ts:1114-1122`, `electron/core/live-agent.ts:1009-1032, 1655-1660, 2081-2087` | **Audio sample-rate contract mismatch**: `BarApp.tsx` captured/downsampled at `24000` Hz for `openai-realtime`, sent `BAR_AUDIO_CHUNK` without rate metadata, and `live-agent.ts` unconditionally resampled `16000 -> 24000` (producing 0.67x slow-motion pitched audio). | Added optional `sampleRate?: number` to `SkyDeskBarApi.sendAudioChunk`, validated `[8000..96000]` in `electron/main.ts` (defaulting omitted rate to `16000`), propagated through `LiveAgentController.onBarAudioChunk` + `preConnectAudioBuf`, normalized Gemini Live to `16000` Hz, and passed `24000` Hz through zero-copy for OpenAI Realtime. |
| **ARCH-2** | Medium | `electron/windows/window-manager.ts:781-816` | `clearOverlay()` did not purge `pendingOverlayEvents`, allowing stale pre-`did-finish-load` events to replay later; `scheduleOverlayHide` and `clearOverlay` also lacked `!webContents.isDestroyed()` checks. | Reset `this.pendingOverlayEvents = []` in `clearOverlay()` and guarded `webContents.send` calls with `!overlay.webContents.isDestroyed()`. |
| **ARCH-3** | Medium | `electron/core/live-agent.ts:1409-1511` | `interactionStatus` (`IDLE` / `IN_PROGRESS`) for extended-thinking models was only inspected inside `if (sc)` (`msg.serverContent`); standalone `interactionStatus: "IDLE"` frames left the bar stuck in thinking/working state. | Added top-level `else if (serverStatus === "IDLE" && !stillReasoning)` branch in `onmessage` to flush transcripts and restore idle/listening state cleanly. |
| **ARCH-4** | Medium | `electron/core/action-executor.ts:186-189, 443-449, 885-891` | `ActionExecutor.executeSingle` truncated `mcp_call` output to 240 chars (`slice(0, 240)`), breaking `read_file` / `list_directory` usability while `mcpHost.callTool` allows 32 KB. | Preserved up to `8192` scrubbed chars in `executeSingle` / `reply` / tool responses while capping `barState.statusText` cleanly at `160` chars via `capStatusText`. |
| **ARCH-5** | Low | `electron/main.ts:288-351, 510-554` | `highlight` and `find` handlers in `dispatchLocalCommand` duplicated the same `resolveUiaOrOcrTarget` + `bindExactPoint` + `bindDisplayBounds` + `executeBatch` flow. | Extracted shared helper `executeBoundTargetBox(...)`. |
| **ARCH-6** | Medium | `electron/core/action-executor.ts`, `electron/core/index.ts:1-17`, `electron/main.ts:52` | `ActionExecutor` previously lived inside `electron/main.ts` alongside top-level Electron `app.*` bootstrap, preventing pure-Node unit and E2E testing of `ActionExecutor`. | Extracted `ActionExecutor`, `NumberedTarget`, `ActionCancelledError`, `ScreenAdapter`, and coordinate helpers into `electron/core/action-executor.ts` with injectable `ScreenAdapter` (lazy-requiring `electron` only when `process.versions.electron` is set) and re-exported from `electron/core/index.ts` and `electron/main.ts`. |

### Perspective 3: Security (Electron Sandbox, CSP, IPC, Policy, Secrets & SSRF)

| ID | Severity | Location | Finding | Concrete Fix Implemented |
|---|---|---|---|---|
| **SEC-1** | Medium | `electron/core/policy.ts:67-79` | `normalizeShellCommandForCheck` only stripped carets `^` between word characters, allowing leading-caret, partial-word quote (`d"el"`, `r"m"`), and combined caret+quote (`^"del^"`, `"^rm"`) shell obfuscation. | Added two-pass de-obfuscation stripping leading/trailing carets, inline quote/caret/backtick splits, and partial-word quotes around command tokens while preserving benign quoted text. |
| **SEC-2** | Medium | `electron/core/policy.ts:82-103` | `scrubSecrets` missed URL hash fragments (`#access_token=...`, `#token=...`, `#id_token=...`, `#refresh_token=...`), hyphenated/camelCase header/JSON secrets (`x-goog-api-key: ...`, `apiKey=...`, `client_secret`, `idToken`, `refreshToken`), and had a nested `(?:[-_]?[a-z0-9]+)*` ReDoS quantifier at line 100. | Extended URL param regex to `[?&#]` (including `id_?token` and `refresh_?token`), extended header/env/JSON regex for `x-goog-`/`apiKey`/`client_secret`/`idToken`/`refreshToken`, and replaced the nested quantifier with linear-time `[a-z0-9_-]{0,48}` (verified `< 50ms` on 5,000-char non-matching probes). |
| **SEC-3** | Medium | `electron/core/live-agent.ts:736-749` | `testProviderApiKey` forwarded `candidateKey` into HTTP headers without rejecting control characters, CRLF, or oversized (`> 512` char) keys. | Added upfront validation rejecting `key.length > 512 || /[\p{Cc}\p{Cf}\r\n]/u.test(key)` before calling `fetchImpl`. |
| **SEC-4** | Medium | `electron/core/key-vault.ts:152-179` | WHATWG `URL` normalizes IPv4-mapped IPv6 to hex (`[::ffff:a9fe:a9fe]`, `[::ffff:0:0]`), bypassing literal `169.254.169.254` checks; `isBlockedMetadataHost` also missed trailing-dot FQDNs (`metadata.google.internal.`), AWS IPv6 IMDS (`fd00:ec2::254`), `0.0.0.0`, and `::`. | Normalized trailing DNS dots (`.replace(/\.+$/, "")`) and added `^::ffff:a9fe:`, `^::ffff:169\.254\.`, `fd00:ec2::254`, `0.0.0.0`, `::`, and `^::ffff:0:0$` blocks to `isBlockedMetadataHost` alongside existing `fe80:` and `metadata.google.internal` checks. |
| **SEC-5** | Low/Med | `electron/main.ts:1139-1146` | `BAR_COMMAND` IPC handler accepted unbounded command string lengths. | Enforced `trimmed.length > 16_384` rejection with an explicit error before command dispatch or history persistence. |
| **SEC-6** | Low | `electron/windows/window-manager.ts:346-367` | `setPermissionCheckHandler` and `setPermissionRequestHandler` checked `webContents === bar.webContents` without asserting `details?.isMainFrame !== false`. | Added explicit `details?.isMainFrame !== false` guard in both permission handlers. |
| **SEC-7** | Pass | `electron/windows/window-manager.ts:190-195, 261-266`, `bar.html`, `overlay.html` | `sandbox: true`, `contextIsolation: true`, `will-navigate` deny, `script-src 'self'`, `object-src 'none'`, `base-uri 'none'`, and `hideFromCapture: false` default. | Verified intact and locked down with automated assertions in `test/tracks/security.test.ts`. |

### Perspective 4: Smooth Working (UX & Latency)

| ID | Severity | Location | Finding | Concrete Fix Implemented |
|---|---|---|---|---|
| **UX-1** | **High** | `src/bar/BarApp.tsx:716` + `electron/core/live-agent.ts:2081-2086` | OpenAI Realtime voice input suffered double-resampling (`24k -> 36k`), degrading transcription accuracy and latency. | Resolved via ARCH-1 (`sampleRate` propagation + `24000 -> 24000` passthrough). |
| **UX-2** | Medium | `src/bar/wave.ts:110-214` | `drawFluidRibbons` allocated `topPts`/`botPts` `[x, y]` tuple arrays (~200 objects/frame at 60 fps = ~12,000 short-lived allocations/sec). | Replaced with pre-allocated `Float32Array` scratch buffers (`ribbonTopX`, `ribbonTopY`, `ribbonBotX`, `ribbonBotY`) grown only when canvas width increases. |
| **UX-3** | Medium | `src/bar/BarApp.tsx:900-905, 1045-1062` | The 260 ms change-driven screen diff detector allocated `new Uint8Array(48 * 27)` on every tick. | Double-buffered two pre-allocated `Uint8Array(48 * 27)` refs (`prevThumbRef`, `currThumbRef`) with a `hasPrevThumbRef` sentinel reset in `stopLiveFeedLoop()`. |
| **UX-4** | Pass | `electron/main.ts:965-996`, `electron/core/action-executor.ts:723`, `electron/main.ts:714-728` | Change-driven 48x27 diff feed, `forceFresh: true` capture, pre-warmed UIA daemon, `skipGlide: true` on click, and `Esc Esc` active-only arming. | Verified intact and covered in `test/tracks/smooth-working.test.ts`. |

### Perspective 5: Code Optimizer

| ID | Severity | Location | Finding | Concrete Fix Implemented |
|---|---|---|---|---|
| **OPT-1** | Medium | `src/bar/BarApp.tsx:254-294` | `downsampleInt16` pushed to a dynamic `number[]` and called `Int16Array.from(...)` 50 times/sec on 20 ms chunks, and lacked explicit `Number.isFinite` rate guards. | Guarded `!Number.isFinite(sourceRate) || !Number.isFinite(targetRate) || !Number.isFinite(ratio)` early, pre-allocated `new Int16Array(Math.max(1, Math.ceil(Math.max(0, input.length - phase) / ratio) + 2))` (supporting `ratio < 1` upsampling safely), guarded loop writes (`outIdx < out.length`), and returned `.subarray(0, outIdx)`. |
| **OPT-2** | Medium | `electron/core/ocr.ts:21-39` | `bgraToRgba` looped byte-by-byte across up to 34 MB frames. | Added `Uint32Array` word-swap fast path when `IS_LITTLE_ENDIAN && bgra.byteOffset % 4 === 0 && bgra.length % 4 === 0`, retaining the byte-loop fallback for unaligned views. |
| **OPT-3** | Low | `electron/core/win32-driver.ts:330-344` | `primaryDisplayIndex` allocated `Buffer.alloc(840)` inside the 64-iteration `EnumDisplayDevicesW` loop. | Hoisted a single reusable `Buffer.alloc(840)` outside the loop and reset via `info.fill(0)`. |
| **OPT-4** | Low | `src/bar/BarApp.tsx` | `playPcm24kChunk` and `warmPlaybackContext` duplicated `AudioContext` creation and resume logic. | Consolidated into a shared `ensurePlaybackContext()` helper. |

### Perspective 6: Legacy & Dead Code Auditor

| ID | Severity | Location | Finding | Concrete Fix Implemented |
|---|---|---|---|---|
| **LEG-1** | Low | `electron/core/win32-uia.ts` | Unused C# instance method `SkyActiveWindow.Probe(int x, int y)` was compiled into PowerShell `Add-Type` on every UIA daemon startup. | Removed dead `Probe` method from `UIA_DAEMON_SCRIPT` while keeping `ProbePoint` and `FocusedControl`. |
| **LEG-2** | Low | `src/shared/tokens.css` | Unused CSS custom properties (`--color-accent-soft`, `--color-fill-active`, `--color-glow`, `--color-shadow`, `--color-surface-solid`, `--ease-spring`, `--motion-move`, `--radius-window`) were unreferenced across CSS and TSX. | Removed unused tokens while preserving every active Light Frosted Liquid Glass token (`--color-specular`, `--color-specular-soft`, `--color-caustic`, `--scrollbar-track`, opal voice tokens). |
| **LEG-3** | Keep | `electron/core/input-guard.ts:60`, `electron/core/key-vault.ts:46-47`, `package.json:60-76` | `easeOutCubic`, `alwaysOnMic`/`wakeWordEnabled`, and `zod`/`ws` in `asarUnpack` remain required by public API/test compatibility and packaged MCP dependencies. | **Preserved** intentionally and guarded against accidental deletion. |

### Perspective 7: QA Tester (Multi-Track Test & Visual Preview Architecture)

- All 7 existing test files (`40` tests) remain untouched and passing.
- Added 6 dedicated multi-track suites under `test/tracks/` (runnable individually or via `npm test`), enforcing zero physical input hijacking and zero `%APPDATA%\SkyDesk` access.
- Added headless/offscreen Electron UI preview capture script (`scripts/capture-ui-previews.mjs`, `npm run screenshots:ui`) producing 7 verified PNG previews in `artifacts/screenshots/` using disposable `tmpDir` `userData` and mocked `getUserMedia`/`getDisplayMedia`.

### Perspective 8: Developer (Interface Contracts)

- `SkyDeskBarApi.sendAudioChunk(pcm16Base64: string, sampleRate?: number): void` (`electron/shared/ipc.ts`, `electron/preload.ts`) — backwards compatible; omitted rate defaults to `16000`.
- `ActionExecutor` (`electron/core/action-executor.ts`) — accepts optional `screenAdapter?: ScreenAdapter` for headless Node testing, returns up to `8192` scrubbed chars for `mcp_call`, and caps `statusText` at `160` chars.
- `LiveAgentController` (`electron/core/live-agent.ts`) — handles `interactionStatus === "IDLE"` at `onmessage` top-level as well as inside `serverContent`, validates key length/control chars in `testProviderApiKey`, formats offline/DNS (`ENOTFOUND`, `EAI_AGAIN`, `ECONNREFUSED`, `fetch failed` cause) and raw SDK JSON errors cleanly via `formatLiveCloseError` & `formatAgentError` (without exposing raw JSON braces or `(code 1006)` on DNS failures), and routes text-turn generation through `gemini-3.5-flash-lite` (with `KeyVaultStore.loadSettings()` auto-migrating legacy `gemini-2.5-flash` / `google/gemini-2.5-flash` entries).

### Perspective 9: Manager (Execution & Risk Register)

1. **Privacy & Secret Vault Isolation**: Enforced via `mkdtempSync` temp dirs and `app.setPath("userData", tmpDir)` before `app.whenReady()`; `%APPDATA%\SkyDesk` is never read or modified.
2. **Input & GUI Safety**: Enforced via mock `Win32Driver`, mock `ScreenAdapter`, and `BrowserWindow({ show: false, paintWhenInitiallyHidden: true })`.
3. **Regression & Visual Fidelity**: Guarded by `npm run typecheck`, `npm run build`, all 7 original suites + 6 new multi-track suites, and visual inspection of `artifacts/screenshots/*.png`.
4. **Release Safety**: No `git push`, GitHub Release, or NSIS installer (`dist:win`) execution.

---

## 3A. User Follow-Up Fixes & Verification

| Follow-Up | Scope | Location | Resolution Implemented & Tested |
|---|---|---|---|
| **Follow-Up #1** | Gemini Live API version, ThinkingLevel & key test pagination | `electron/core/live-agent.ts:888-917, 1056-1058, 1494` | Pinned `GoogleGenAI` to `httpOptions: { apiVersion: "v1beta" }`, retained `ThinkingLevel.LOW` (never `MINIMAL`), and verified multi-page `nextPageToken` lookup in `testProviderApiKey`. |
| **Follow-Up #2** | Offline / DNS error clarity (`ENOTFOUND`, `code 1006`) | `electron/core/live-agent.ts:727-830` | Added `detectNetworkOfflineMessage` in both `formatLiveCloseError` and `formatAgentError` so `ENOTFOUND` / `EAI_AGAIN` / `ECONNREFUSED` / `fetch failed` (`cause`) emit clear offline/DNS diagnostics without opaque `(code 1006)` suffixes. |
| **Follow-Up #3** | Retired `gemini-2.5-flash` migration & raw JSON error cleanup | `electron/core/key-vault.ts:37-65, 322-331`, `electron/core/live-agent.ts:30, 694-725, 795-808, 2428-2432` | Replaced retired `gemini-2.5-flash` / `google/gemini-2.5-flash` defaults with `gemini-3.5-flash-lite` / `google/gemini-3.5-flash-lite`, added `migrateRetiredModel` in `KeyVaultStore`, and added `extractJsonErrorPayload` in `formatAgentError` / `formatLiveCloseError` to unwrap SDK JSON payloads into scrubbed human-readable text. |

---

## 4. Multi-Track Test Coverage Matrix

| Track / Command | File(s) | Coverage Scope |
|---|---|---|
| `npm run test:dsa` | `test/tracks/dsa.test.ts` | `minimumJerk`, `matchTextLabel`, `findControlAtPoint`, `OpenAiToolTurnTracker`, `isolateBrightUiText` |
| `npm run test:arch` | `test/tracks/architecture.test.ts` | IPC parity, `WindowManager` `clearOverlay` & `setContentProtection`, `ActionExecutor` 8192-char `mcp_call` + abort, `sampleRate` propagation, plus Follow-Up #1/#2/#3 (`nextPageToken`, `ENOTFOUND`/no `code 1006`, JSON unwrap, `gemini-3.5-flash-lite` migration) |
| `npm run test:security` | `test/tracks/security.test.ts` | Leading-caret / partial-quote / caret+quote shell obfuscation, `scrubSecrets` ReDoS linear-time guard & OIDC/hash/header keys, `testProviderApiKey` CRLF/size rejection, IPv6 IMDS & trailing-dot SSRF, `BAR_COMMAND` 16KB bound, HTML CSP & Electron `sandbox`/`isMainFrame` |
| `npm run test:smooth` | `test/tracks/smooth-working.test.ts` | `downsampleInt16` continuity/upsampling/non-finite rate guards/clipping, `resamplePcm16Base64` passthrough latency, `WaveRenderer`/`ridge`/`computeRmsLoudness`, `interactionStatus: "IDLE"` recovery, `skipGlide: true` & `Esc Esc` |
| `npm run test:optimizer` | `test/tracks/optimizer-legacy.test.ts` | `bgraToRgba` aligned vs unaligned + 1080p speed, dead code removal invariants + Light Frosted Liquid Glass token retention, 5000+ control `findControlAtPoint` speed, bounded `preConnectAudioBuf` |
| `npm run test:e2e` | `test/tracks/e2e-flows.test.ts` | End-to-end offline flows: (a) `show numbers` -> numbered click -> clear, (b) Always-On Wake standby -> wake phrase action, (c) MCP `write_file` & dangerous chord approval Cancel vs Allow, (d) `Esc Esc` emergency abort + Ollama HTTP mock loop |
| `npm test` | `test/*.test.ts test/tracks/*.test.ts` | Runs all 7 original suites + all 6 multi-track suites |
| `npm run screenshots:ui` | `scripts/capture-ui-previews.mjs` | Renders and verifies 7 offscreen Light Frosted Liquid Glass UI previews under `artifacts/screenshots/` |

---

## 5. Local Verification Instructions

Run the full verification pipeline locally (PowerShell or bash):

```bash
npm run typecheck
npm run build
npm test
npm run test:dsa
npm run test:arch
npm run test:security
npm run test:smooth
npm run test:optimizer
npm run test:e2e
npm run screenshots:ui
```

All generated UI preview PNGs are saved under `artifacts/screenshots/` (git-ignored via `.gitignore`):
- `01-bar-idle.png`
- `02-bar-listening.png`
- `03-bar-thinking-working.png`
- `04-settings-general.png`
- `05-settings-models.png`
- `06-settings-plugins-history.png`
- `07-overlay-targets-and-approval.png`
