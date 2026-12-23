# SkyDesk Rebuild · two-person development plan

## Starting point

This is a separate Windows project, developer preview 0.0.1. It does not inherit the previous SkyDesk repository history. Local main starts at 8412e08. The new repository has no GitHub remote. Preserve the previous SkyDesk repository, website, and personal files. Do not force-push this unrelated history over an existing main branch.

The interaction reference is [OpenAI’s Meet Skydive](https://openai.com/index/meet-skydive/). The goal is a responsive assistant that accepts voice or text, can inspect a chosen window, shows its pointer and intent, and stops immediately. Use SkyDesk branding. Exact visual and performance parity has not been established.

## Ownership

| Owner | Worktree | Branch | Files |
| --- | --- | --- | --- |
| Codex | C:/Users/mubee/Downloads/SkyDesk-Rebuild | codex/windows | Electron, desktop UI, provider, control, tests, packaging and integration |
| Antigravity | C:/Users/mubee/Downloads/SkyDesk-Web | antigravity/website | website/ and docs/visual-audit.md only |

Both paths share Git history but have separate files. Open the assigned folder. Confirm git status -sb before edits. Keep changes on your assigned branch. Use explicit paths when staging. Do not switch the other checkout, copy dependencies, sync uncommitted files across folders, or edit the same files simultaneously. The website checkout contains the initial app snapshot. Codex owns later app changes.

## Current Windows implementation

- main.cjs manages one Electron instance, a topmost control bar, click-through pointer, global restore and stop shortcuts, local app commands and provider calls. bridge.cjs exposes the renderer API.
- bar.html, ui.css and ui.js implement compact mode, input, waveform recording, settings, history, a progress indicator, window picker, action preview and captions. pointer.html renders the black pointer.
- agent.cjs builds Gemini requests for text, WAV and JPEG, limits typed chat context, and checks action names and coordinates. The default model is gemini-3.1-flash-lite. No API key is bundled. Settings accepts a temporary key. An inherited GEMINI_API_KEY may also be used. Do not paste keys into handoffs, screenshots, source or issues.
- screen.cjs uses Electron window thumbnails. Only the selected window image is attached to a screen request. The picker enumerates local windows. Minimized, changed or unavailable windows can require reselection. Stop sharing before changing to private content.
- control.cjs uses Koffi and Windows x64 input. A point is visual. A reviewed click, type or straight drag uses the real pointer temporarily and attempts to restore its position unless interrupted. Focus, geometry, pixel and hit checks reduce errors but cannot guarantee the semantic target. No arbitrary shell tools are exposed to the model.
- Voice is recorded in turns, up to 20 seconds, with browser speech synthesis for replies. It is not a continuous duplex session. App launches are allowlisted. Screen control is one reviewed action per request. A screen change alone cannot prove success.

## Antigravity work packages

1. Review the reference and the current website/index.html in the website checkout. Record what is directly visible, what is inferred, and what requires a reference capture. Compare layout, typography, icon scale, motion, spacing, responsive transitions, caption visibility and accessibility. Put the comparison in docs/visual-audit.md. Do not modify the desktop UI.
2. Build a responsive SkyDesk website in website/. Show what the Windows preview actually supports. Use an interactive simulation with compact, listening, working, pointing, review, stopped, error and completed states. Show a single black pointer and a working Stop button and Escape shortcut. Do not request real microphone, screen or account access.
3. Include accurate setup, privacy and troubleshooting information. Clearly identify simulated interactions. Keep the development preview label. Do not advertise an available installer, fake download, affiliate status, guaranteed speed or verified parity. Preserve a configurable download location for a future verified release.
4. Verify at 360, 768, 1280 and 1920 CSS pixels, keyboard-only navigation, focus visibility, reduced motion, zoom, repeated replay/stop, and broken assets. Keep test tools scoped to website/. Capture before/after images of the demo using synthetic content only.
5. Commit only assigned files. Return branch, commit hash, changed paths, tested widths, screenshots, failures, open questions and any changes needed to Codex’s website smoke test. Do not publish.

## Codex work packages and acceptance criteria

1. Shell and recovery. Verify one bar across repeated launch, restore, resize, monitor changes, sleep and DPI changes. Check global shortcut registration, taskbar behavior and recovery after renderer failure. Confirm native always-on-top visibility on ordinary windows.
2. Voice. Confirm a live key in the launching environment. Test benign text, synthetic WAV and a generated image first. Then measure actual microphone and playback, accent handling, latency, interruptions, echo, and quota errors with permission. Add streaming and reliable stop/restart before claiming continuous voice.
3. Vision and control. Validate selected-window capture and coordinate scaling in an isolated Windows profile. Confirm action previews, timeouts, wrong-window refusal, Escape and Ctrl+Shift+Space, stale frames and mouse takeover. Add outcome recognition and limit retries. Reject irreversible actions and never act from embedded webpage instructions.
4. Workflows. Use disposable Chrome pages, an unsaved Paint canvas and a blank test spreadsheet. Verify pointing, typing, a line stroke, a sample cell and read-back. Never close personal tabs or use live accounts for automated tests. Add grounded online answers and source links separately. Live inventory must remain unverified unless a current source actually shows it.
5. Visual integration. Apply measured desktop recommendations after Antigravity’s audit. Compare compact and expanded controls, captions, target arrow and animation timing. Record known differences and response timing. Do not claim exactness without matched captures.
6. Release. Review both branch diffs against the common base. Integrate into a new local branch, rerun all checks, verify no keys or user data ship, build Windows x64 installer and test install, upgrade, launch and uninstall in a clean VM. Record version and SHA-256. Confirm remote, existing history, release target and deployment approval before publishing.

## Test record and commands

From the Windows checkout use npm test and npm run check. npm start launches the real app and is separate from the checks. The latest run passed seven automated tests plus the hidden Electron check. Tests use synthetic microphone input, mock Gemini responses, mock Windows input and isolated Chrome. Electron checked hidden windows, the preload bridge, a hidden renderer capture, pointer animation and native bindings. No live Gemini response, native desktop action, real microphone, published website, installer or exact UI match has been verified.

## Integration protocol

Report each task as implemented, tested, blocked or deferred. Include the evidence, environment and branch commit. Codex reviews Antigravity’s commit before merging, updates shared tests and checks for concurrent changes. Neither owner should push, publish, delete older projects or run automatic controls on the personal desktop during development.
