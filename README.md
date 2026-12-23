# SkyDesk Rebuild · Windows developer preview

Independent implementation in a new repository. No previous SkyDesk source, user settings, or keys are required.

## Run locally

Use Node 24 and Chrome on Windows. Run `npm ci` on a clean checkout, then `npm start`.

- `Ctrl+Space` restores and focuses the bar (if available).
- `Ctrl+Shift+Space` triggers emergency stop (cancels active requests, clears pending previews, hides pointer).
- Click the rounded blue orb to toggle compact mode.
- `Escape` cancels the current request, closes open panels, and restores focus.
- Settings (`⚙`) contains display switching, `Keep bar expanded`, voice pause-to-send, continuous listen-after-reply, online search toggle, session key input (press `Enter` or `Use key`), and `Quit SkyDesk`.

Try `demo cursor`, `open Chrome`, `open Paint`, or `open Google Sheets`. Opening Sheets uses the default browser. App launches are detached allowlisted processes and do not verify that the target loaded. The pointer overlay is visual and never clicks.

For Gemini (`gemini-3.1-flash-lite`), enter a key in Settings (in-memory only, never written to disk) or supply `GEMINI_API_KEY` to the launching process. Tap the waveform, speak, then tap again (or enable pause-to-send). Audio is submitted after stop or 20 seconds, and the `■` Stop button remains active during speech playback. Session log holds up to 20 entries in memory; chat context sends the latest 8 turns (reset when switching shared windows).

## Verification & packaging

1. `npm test` — Runs unit tests (`logic.cjs`, `agent.cjs`, `control.cjs`) plus Playwright isolated UI checks covering `bar.html`, synthetic microphone WAV encoding (`AudioContext` kept open until decode), Settings key status and `Enter`-to-save, history clear + `Escape` focus restore, window picker/action preview, `pointer.html` GPU `transform` animation + drag line + reduced-motion snap, and the integrated `website/index.html` across `360`, `768`, `1280`, and `1920` px.
2. `npm run check` — Launches hidden Electron windows, verifies strict CSP with zero console errors, preload bridge, `alwaysOnTop`, capture/pixel-diff helper, native `koffi` bindings, and pointer animation, and cleans up its temporary `userData` directory on exit.
3. `npm run installer` — Builds the unsigned local Windows x64 NSIS preview installer in `out/SkyDesk Preview Setup 0.0.1.exe`.
4. See [HANDOFF.md](HANDOFF.md) and [docs/visual-audit.md](docs/visual-audit.md) for architecture details, audit measurements, and remaining live verification limits.

Reference for interaction goals: [Meet Skydive](https://openai.com/index/meet-skydive/). This preview does not claim visual or performance parity.
