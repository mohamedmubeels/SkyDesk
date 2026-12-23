# SkyDesk Rebuild · Status & Verification Handoff

## Project overview

Independent clean-room Windows developer preview (`0.0.1`), inspired by [OpenAI’s Meet Skydive](https://openai.com/index/meet-skydive/) under SkyDesk branding. No previous SkyDesk repository history, API keys, or personal settings are used.

The previous `antigravity/website` branch (`b53a636`) has been merged cleanly into `codex/windows` (`0704e77`). Antigravity now maintains both the desktop app and the website inside `C:\Users\mubee\Downloads\SkyDesk-Rebuild` on `codex/windows`.

## Current implemented components

- **`main.cjs`:** Single-instance Electron host with topmost bar and click-through pointer overlays, `Ctrl+Space` / `Ctrl+Shift+Space` shortcuts, display switching, crash recovery, strict session permission handlers (audio-only `media` for `bar.html`), `will-navigate` / `will-redirect` blocking, `nodeIntegration: false`, detached app launchers (Chrome, Paint with Win11 `WindowsApps` fallback, Sheets URL), IPC payload validation and size caps, `key-status` indicator event (boolean/source only, never exposing the key), and temporary `userData` cleanup on `--isolated-check`.
- **`bridge.cjs`:** Validated preload bridge returning unsubscribe functions and exposing only safe channels (`expand`, `stop`, `move`, `shortcuts`, `key-status`).
- **`logic.cjs`:** Multi-monitor `place()` math and strict string-safe `intent()` routing (rejects non-strings and cross-brand phrases like `open google paint`).
- **`agent.cjs`:** Gemini `gemini-3.1-flash-lite` client supporting text, WAV audio, JPEG single-window images, markdown-fence stripping before strict JSON schema validation, thought-part filtering, prompt/audio size caps, and separated Google Search grounding requiring verified HTTPS source links.
- **`screen.cjs`:** Opt-in single-window `desktopCapturer` capture excluding self-titles (`SkyDesk`, `SkyDesk Pointer`, `SkyDesk Preview`), zero-dimension guards, DIP coordinate conversion, drag-end payload for pointer preview, pixel-change refusal (`unchanged`), and 20-second expiring action preview.
- **`control.cjs`:** Koffi/Win32 `SendInput` input layer with bounds positivity check, foreground/hit/modifier/mouse-takeover guards, guaranteed button release on interrupted drags (even if cursor restore throws), and Unicode typing.
- **`bar.html`, `ui.css`, `ui.js`, `orb.svg`:** Strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:`), inline SVG icons with full ARIA (`aria-label`, `aria-expanded`, `aria-controls`, `aria-pressed`), 5-bar compositor waveform gated by `prefers-reduced-motion: no-preference`, Forced Colors borders, Settings key status badge + `Enter`-to-save, structured session log (20 UI entries vs 8 chat context turns) + Clear, focus restoration on `Escape`, `AudioContext` kept open until `decodeAudioData` finishes (plus stereo downmix & MIME-typed `Blob`), markdown-stripped speech playback with active `■` Stop button, and specific mic error messages.
- **`pointer.html`, `pointer.css`, `pointer.js`:** Strict externalized CSP, GPU-composited `transform: translate3d(...)` motion, consistent `(3, 3)` tip hotspot, dashed drag-line preview, and instant snap under `prefers-reduced-motion: reduce`.
- **`website/` & `docs/visual-audit.md`:** Merged from `antigravity/website` (`b53a636`) — responsive light/dark/forced-colors site with 12-state offline simulation, Chrome/Paint/Sheets examples, install/API setup, privacy, FAQ, configurable developer-preview download hook, and 13-dimension visual audit.

## Verified checks (isolated / no live keys or desktop control)

- `npm test`: unit tests (`logic.cjs`, `agent.cjs`, `control.cjs`) + Playwright isolated UI, synthetic mic WAV, `pointer.html` transform/drag/reduced-motion, and merged `website/index.html` at `360`, `768`, `1280`, and `1920` px.
- `npm run check`: hidden Electron shell verification (`alwaysOnTop`, zero console errors, capture + `unchanged`, native `koffi` bindings, pointer animation, temp dir cleanup).
- `npm run installer`: unsigned local Windows x64 NSIS preview build (`out/SkyDesk Preview Setup 0.0.1.exe`; exact SHA-256 recorded in session output).

## Remaining unverified / future work

1. **Live Gemini verification:** `GEMINI_API_KEY` was not set in the Windows environment during development; live text, audio, image, and Google Search grounding calls have not been run against Google's servers.
2. **Real-world microphone & duplex voice:** Voice currently works in tap/pause-to-send turns (up to 20s) + `speechSynthesis`. Continuous WebSocket duplex audio (Gemini Live API) and acoustic echo/interruption testing remain future work.
3. **Physical Windows workflows:** Automated tests keep desktop input mocked. Live verification on disposable Chrome, unsaved Paint, and blank Sheets windows (plus DPI/multi-monitor/sleep recovery) should be performed manually by the user.
4. **Electron major upgrade:** Currently on `electron ^39.8.10` (EOL May 2026); upgrading to the current stable line (`45.8.2` as of Dec 2026) and testing `koffi` + `electron-builder` packaging is recommended before any public release.
5. **Code signing & publishing:** NSIS installer is unsigned (`signAndEditExecutable: false`). Nothing has been pushed to GitHub or deployed to a public website.
