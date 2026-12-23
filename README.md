# SkyDesk Rebuild · Windows developer preview

Independent implementation in a new repository. No previous SkyDesk source, user settings, or keys are required.

## Run locally

Use Node 24 and Chrome on Windows. Run `npm ci` on a clean checkout, then `npm start`. Ctrl+Space restores the bar if the shortcut is available. The orb toggles compact mode. Escape cancels the current request when the bar has focus. Settings contains Quit.

Try `demo cursor`, `open Chrome`, `open Paint` or `open Google Sheets`. Opening Sheets uses the default browser. App launch requests do not verify that the target loaded. The pointer is a demonstration and never clicks.

For Gemini, enter a new key in Settings or supply GEMINI_API_KEY to the launching process. The key is session-only. Tap the waveform, speak, then tap it again. Audio is submitted after the second tap or 20 seconds. Stop cancels. Recognized launch commands can start those three apps without another prompt. Other questions and recordings use Gemini. Session history holds up to 20 responses in memory.

## Phases and verification

1. Window shell. Run `npm run check` for hidden Electron windows, preload, always-on-top flags and pointer animation. This bypasses launch commands and shortcuts.
2. Bar, voice capture and cursor. Run `npm test` for local command routing, layout, simulated microphone WAV output, bar controls and cursor replay in isolated Chrome.
3. Website. Open website/index.html. The browser test checks the demo and Escape on narrow and desktop layouts.
4. Choose the window icon to share a window with Gemini on each new request. Use the sharing chip to disconnect. A pointer preview is visual. Apply once authorizes a real click, text insertion or drag. Ctrl+Shift+Space requests a stop. Use only disposable windows during evaluation.
5. See [the handoff](HANDOFF.md) for the two worktrees, verification limits and remaining phases.

Reference for interaction goals: [Meet Skydive](https://openai.com/index/meet-skydive/). This preview does not establish visual or performance parity.
