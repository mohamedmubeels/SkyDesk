# Pull Request: Electron 45 Upgrade, Gemini Live Duplex Voice, Verification & Release Readiness

## Summary

Prepares `SkyDesk-Rebuild` (`codex/windows`) for Windows production and release readiness across requirements R1–R5 while preserving strict R6 safety boundaries:

- **R1 — Electron `39 -> 45.8.2` Upgrade & Compatibility:**
  - Upgraded `electron` from `^39.8.10` to `^45.8.2` (`v45.8.2` verified) in `package.json` / `package-lock.json`.
  - Updated `main.cjs` `console-message` listener for Electron 40+ `(event, details)` payloads while keeping backward-compatible fallback, and verified `koffi ^3.5.1`, `desktopCapturer`, `globalShortcut`, `AudioWorklet`, and `electron-builder ^26.18.0` NSIS packaging.
- **R2 — Continuous Duplex Voice via Gemini Live API (`gemini-3.8-live`):**
  - Added main-process WebSocket client `live.cjs` (`gemini-3.8-live`, Node 24 native `WebSocket` with `WebSocketImpl` injection) keeping API keys strictly in main-process memory and redacting `key=`, `access_token=`, and `AIza...` tokens via `redactSecrets()`.
  - Added `audio-worklet.js` (`pcm-capture-processor`) for 16 kHz mono PCM16 capture (with `ScriptProcessorNode` fallback outside Electron/HTTP contexts) and 24 kHz mono PCM16 playback queue in `ui.js` with odd-byte-length guard, instant barge-in queue clearing on `interrupted`, live transcripts, `#web` Google Search grounding links, mid-session `#prompt` text steering (`liveText`), non-destructive `go-away` warnings, and allowlisted `run_desktop_command` tool execution (`demo cursor`, `open Chrome`, `open Paint`, `open Google Sheets` via `logic.intent()`).
  - Added Settings `#duplex` toggle (`Continuous duplex voice (Gemini Live)`, persisted in `localStorage.duplex`, default `true`) in `bar.html` / `ui.js` while automatically routing shared-window (`source`) requests and unchecked-duplex turns through the existing turn-based `MediaRecorder` -> `agent.cjs` (`gemini-3.1-flash-lite`) flow for reviewed `#review` / `pointer.html` actions.
  - Updated `bridge.cjs` with `liveStart`, `liveAudio`, `liveAudioEnd`, `liveText`, `liveStop`, and `'live-event'`; added `"live.cjs"` and `"audio-worklet.js"` to `package.json` `build.files`; added unit tests in `live.test.cjs` and loopback HTTP `AudioWorklet` Playwright tests in `phase.test.cjs`.
- **R3 — Live Gemini & Disposable Windows Verification (`scripts/verify-live.cjs`):**
  - Added `npm run verify:live` (`scripts/verify-live.cjs`, excluded from `build.files`) running Node Gemini checks (`text`, `audio`, `image`, `google_search`, `live_websocket`) and an isolated Electron runner verifying `logic.place()`, `desktopCapturer`, and `control.cjs` input strictly against newly launched disposable Chrome and MS Paint windows identified via pre/post-launch window diffing.
- **R4 — NSIS Installer Build & Code-Signing Readiness (`scripts/check-signing.cjs`):**
  - Removed `signAndEditExecutable: false` from `package.json` `build.win` so `electron-builder` automatically signs when `CSC_LINK` / `WIN_CSC_LINK` or a store cert is configured.
  - Added `npm run verify:signing` (`scripts/check-signing.cjs`) inspecting `CSC_LINK`, `WIN_CSC_LINK`, `Cert:\CurrentUser\My` (`EKU 1.3.6.1.5.5.7.3.3`), SHA-256 digests, and `Get-AuthenticodeSignature`.
- **R5 — Documentation, Website Honesty Sync & Release Checklist:**
  - Updated `README.md`, `HANDOFF.md`, and `website/index.html` to reflect Electron `45.8.2`, Gemini Live duplex voice alongside turn-based fallback, and honest verification/signing status (keeping `#download-config` `data-release-verified="false"`, `#download-btn` `aria-disabled="true"`, and all simulation DOM selectors intact).
  - Added `docs/release-checklist.md` and `PR_DESCRIPTION.md`.

---

## Verification Evidence

| Check | Command | Result |
| --- | --- | --- |
| Electron version | `npx electron -v` | `v45.8.2` |
| Automated unit + Playwright suite | `npm test` | **17/17 PASS** (0 failures, 0 console/page errors; 6 tests in `control.test.cjs` covering `agent.cjs` + `control.cjs`, 8 tests in `live.test.cjs` covering `live.cjs` including mixed `Blob`+sync ordering and underscore-prefixed token redaction, and 3 tests in `phase.test.cjs` covering `logic.cjs`, `bar.html`, `pointer.html`, loopback HTTP `AudioWorklet` duplex voice, and `website/index.html` at `360/768/1280/1920` px) |
| Hidden Electron runtime check | `npm run check` | **PASS** (`Hidden Electron check passed`, zero console errors, temp `userData` cleaned up) |
| Disposable desktop & multi-monitor check | `npm run verify:live` (Electron stage) | **PASS** (`synthetic_jpeg_decode`, `multi_monitor_place` `1536x864@1.25` + virtual bounds, `disposable_chrome` `cursorRestored=true focusGuard=true`, `disposable_paint` `cursorRestored=true focusGuard=true`) |
| Live Gemini API check | `npm run verify:live` (Node stage) | **`BLOCKED/UNVERIFIED`** (`GEMINI_API_KEY` / `USER_GEMINI_API_KEY` unset; not fabricated) |
| NSIS installer build | `npm run installer` | **PASS** (`out/SkyDesk Preview Setup 0.0.1.exe`, `122,122,097` bytes; `out/win-unpacked/SkyDesk Preview.exe`, `250,944,512` bytes) |
| Code-signing status check | `npm run verify:signing` | **`UNSIGNED`** (`Authenticode Status: NotSigned`; reports live build hashes — installer SHA-256 `ef89d29880a4a0b9c3d935a510afbad0aca1e355aab38706142721060a1820b8`, unpacked `.exe` SHA-256 `0f6ff6ad86fca3d983933964bda9acf55c7fe40bc036f5a816cfe02b4f250222`) |

---

## Honest Boundaries & Remaining Pre-Release Gates

1. **Live Gemini API (`BLOCKED/UNVERIFIED`):** `GEMINI_API_KEY` and `USER_GEMINI_API_KEY` were unset in this environment; live `gemini-3.8-live` and `gemini-3.1-flash-lite` responses and real microphone/speaker acoustic echo behavior remain unverified until `npm run verify:live -- --require-live` and interactive QA are run with a user-supplied key.
2. **Unsigned Installer (`UNSIGNED`):** `CSC_LINK`, `WIN_CSC_LINK`, and `Cert:\CurrentUser\My` Code Signing certificates are absent. Follow `docs/release-checklist.md` to sign and verify `Status === 'Valid'` before public distribution or enabling `#download-config` in `website/index.html`.
3. **Physical Multi-Monitor Hardware:** Verified `1` physical display (`1536x864@1.25`) plus virtual negative-coordinate/narrow bounds; multi-display mixed-DPI hardware switching should be spot-checked when multiple monitors are connected.

---

## R6 Safety Compliance

- No commits were pushed to GitHub and no website deployment was performed.
- No unrelated repositories, worktrees (`SkyDesk-Web`), or personal files were modified or deleted.
- Zero API keys or secrets appear in source files, tests, docs, or logs.
- All desktop automation verification in `scripts/verify-live.cjs` targeted strictly newly spawned disposable Chrome and MS Paint windows using pre/post-launch window diffing and cleaned them up on exit.
