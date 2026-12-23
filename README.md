# SkyDesk Rebuild · Windows developer preview

Independent implementation in a new repository. No previous SkyDesk source, user settings, or keys are required.

- **Desktop runtime:** Electron `45.8.2` (`electron ^45.8.2`), `electron-builder ^26.18.0`, `koffi ^3.5.1`, Node 24 (`v24.16.0`), Windows 10/11 x64.
- **Voice & AI:** Continuous duplex streaming voice via Gemini Live API (`gemini-3.8-live` in `live.cjs` + `audio-worklet.js`) alongside turn-based fallback (`gemini-3.1-flash-lite` in `agent.cjs`).

## Run locally

Use Node 24 and Chrome on Windows. Run `npm ci` on a clean checkout, then `npm start`.

- `Ctrl+Space` restores and focuses the bar (if available).
- `Ctrl+Shift+Space` triggers emergency stop (cancels active requests, closes live voice sessions, clears pending previews, hides pointer).
- Click the rounded blue orb (`#orb`) to toggle compact mode (disabled while live duplex voice, active requests, or window sharing are running).
- `Escape` cancels the current request or live session, closes open panels, and restores focus to the trigger control.
- Settings (`⚙`) contains `Keep bar expanded`, `Continuous duplex voice (Gemini Live)` (`#duplex`, enabled by default), `Send after a pause in speech` (turn-based fallback), `Listen again after each spoken answer` (turn-based fallback), `Search online for voice and text questions` (`#web`), `Next display`, session key input (press `Enter` or `Use key`), and `Quit SkyDesk`.

### Continuous duplex voice vs. turn-based fallback

- **Continuous duplex voice (`live.cjs` + `audio-worklet.js`, `gemini-3.8-live`):** When `#duplex` is checked and no shared window is active, clicking the waveform starts a main-process Gemini Live WebSocket session (`wss://...BidiGenerateContent` with API keys kept in main-process memory and redacted from errors). The renderer captures 16 kHz mono PCM16 via `AudioWorklet` (`audio-worklet.js`, falling back to `ScriptProcessorNode` outside Electron/HTTP contexts), streams chunks to Gemini Live, and plays back 24 kHz mono PCM16 audio with instant barge-in queue clearing on `interrupted`, live input/output transcriptions, `#web` Google Search grounding links, mid-session typed steering via `#prompt`, and the allowlisted `run_desktop_command` tool (`demo cursor`, `open Chrome`, `open Paint`, `open Google Sheets`).
- **Turn-based fallback (`agent.cjs`, `gemini-3.1-flash-lite`):** When a window is shared (`source` active, which requires structured JSON `{ action, x, y }` plans for `#review` and `pointer.html`), when `#duplex` is unchecked, or for standalone typed questions, SkyDesk routes through `desk.ask` -> `agent.cjs` (WAV audio up to 20s with optional RMS pause-to-send + `speechSynthesis` reply, or single-window JPEG inspection + 20s expiring `Apply once` review).

Try `demo cursor`, `open Chrome`, `open Paint`, or `open Google Sheets`. Opening Sheets uses the default browser. App launches are detached allowlisted processes and do not verify that the target loaded. The pointer overlay is visual and never clicks.

For Gemini, enter a key in Settings (in-memory only, never written to disk) or supply `GEMINI_API_KEY` to the launching process. Session log holds up to 20 entries in memory; turn-based chat context sends the latest 8 turns (reset when switching shared windows).

## Verification & packaging

1. `npm test` — Runs 17/17 automated tests (`control.test.cjs`, `live.test.cjs`, `phase.test.cjs`): 6 tests in `control.test.cjs` covering `agent.cjs` + `control.cjs`, 8 tests in `live.test.cjs` covering `live.cjs` (setup payload, `setupComplete` gating, audio/text/tool framing, multi-part filtering, mixed `Blob` + sync frame ordering, underscore-prefixed token redaction), and 3 tests in `phase.test.cjs` covering `logic.cjs`, `bar.html` (both turn-based `file://` and loopback HTTP `AudioWorklet` duplex voice, 24 kHz playback, barge-in, transcripts, fallback routing), `pointer.html` GPU `transform` animation + drag line + reduced-motion snap, and `website/index.html` across `360`, `768`, `1280`, and `1920` px with zero console/page errors.
2. `npm run check` — Launches hidden Electron `45.8.2` windows (`--isolated-check`), verifies strict CSP with zero console errors, preload bridge, `alwaysOnTop`, capture/pixel-diff helper, native `koffi` bindings, and pointer animation, and cleans up its temporary `userData` directory on exit (`Hidden Electron check passed`).
3. `npm run verify:live` — Runs `scripts/verify-live.cjs`: checks live Gemini (`text`, `audio`, `image`, `google_search`, `live_websocket`) in Node and spawns an isolated Electron runner to test `logic.place()` across displays plus `desktopCapturer` and guarded `control.cjs` input strictly against newly launched disposable Chrome and MS Paint windows (cleaning up only newly spawned PIDs/profiles).
   - **Current status:** Local disposable Chrome, Paint, synthetic JPEG, and `place()` checks **PASS** (`displays=1` physical display verified plus virtual multi-monitor bounds); live Gemini API checks report **`BLOCKED/UNVERIFIED`** when `GEMINI_API_KEY` / `USER_GEMINI_API_KEY` is unset (never fabricated).
4. `npm run installer` — Builds the Windows x64 NSIS preview installer in `out/SkyDesk Preview Setup 0.0.1.exe` and unpacked binary in `out/win-unpacked/SkyDesk Preview.exe`.
5. `npm run verify:signing` — Runs `scripts/check-signing.cjs` to inspect `CSC_LINK`, `WIN_CSC_LINK`, `Cert:\CurrentUser\My` (Code Signing EKU `1.3.6.1.5.5.7.3.3`), live build SHA-256 digests, and PowerShell `Get-AuthenticodeSignature`.
   - **Current installer status:** **`UNSIGNED`** (no valid Windows Code Signing certificate configured; `Authenticode Status: NotSigned`).
   - `out/SkyDesk Preview Setup 0.0.1.exe` (`122,122,097` bytes) SHA-256: `ef89d29880a4a0b9c3d935a510afbad0aca1e355aab38706142721060a1820b8`
   - `out/win-unpacked/SkyDesk Preview.exe` (`250,944,512` bytes) SHA-256: `0f6ff6ad86fca3d983933964bda9acf55c7fe40bc036f5a816cfe02b4f250222` (run `npm run verify:signing` to confirm live build hashes; see [docs/release-checklist.md](docs/release-checklist.md) for signing and publishing steps).
6. See [HANDOFF.md](HANDOFF.md), [docs/release-checklist.md](docs/release-checklist.md), [PR_DESCRIPTION.md](PR_DESCRIPTION.md), and [docs/visual-audit.md](docs/visual-audit.md) for architecture details, release readiness, and verification limits.

Reference for interaction goals: [Meet Skydive](https://openai.com/index/meet-skydive/). This preview does not claim visual or performance parity.
