# SkyDesk 0.1.4 integration audit

## Scope

The Windows app combines the movable bar, saved position, mini icon and tray controls with the performance and interface changes in one Electron application. The existing application ID, settings location and DPAPI vault are preserved. Public [Skydive demonstrations](https://learn.chatgpt.com/docs/features/skydive) and [control descriptions](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows) guided the interaction design. SkyDesk uses its own artwork, provider integrations and native driver.

## Findings and changes

| Area | Problem observed | Change and verification |
| --- | --- | --- |
| Startup | Loading provider SDKs up front and waiting for the filesystem server could delay unrelated commands. | Load provider clients on demand, create the bar first, handle local commands immediately and bound plugin readiness waits for model calls. The Electron smoke test times the first help command before testing MCP. |
| Command lifetime | A completed promise could stay in the active command slot. Replacing a long request could also discard the next draft. | Only clear the current run and clear the submitted text before waiting. A local server holds a request while the user redirects or stops the task. |
| Progress and approvals | Tool completion could hide Stop between model steps. Declining a tool could leave further steps queued. | Keep intermediate actions in the working state, report the step limit, and stop the task on refusal or timeout. The smoke test holds step three open and checks both outcomes of an actual filesystem approval in a temporary directory. |
| Vision | Multiple previous screenshots accumulated in successive requests. Redundant encodes and a delayed overlay could make the pointer appear behind an action. | Preserve tool and text history, keep only the newest available screen in follow-up requests, check for visual changes before encoding and remove the extra cursor interpolation delay. The loopback test counts image attachments. |
| Voice | Speculative capture could start before a key was configured. Interruptions could leave a cancelled turn active, and stale callbacks could restart capture. | Validate provider configuration before requesting media, retire replaced turns and sockets, reset wake state and stop on a lost track. Automated checks cover missing credentials, simulated voice events and typed redirection. |
| Desktop controls | A stale display selection or target number could move an action away from the inspected control. Dragging or resizing the new compact view could clip it. | Bind physical targets to the inspected display, invalidate stale numbers, clamp saved coordinates and include the floating icon in the measured height. Window mocks and preview captures cover the layout. |
| Input timing | Fixed waits added up during pointer motion and typing. | Use elapsed time for glides, skip overdue frames and yield between groups of characters while checking focus. Speed is configurable. Tests cover duration bounds and cadence. |
| Settings | Users lacked a visible activity indicator, custom instructions and provider accounting. | The bar uses indeterminate progress. Models shows the latest token report. On request, [OpenRouter account credits](https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits) or a capped key allowance are labeled separately. Gemini and OpenAI open provider billing. A missing balance is never represented as zero. |
| Packaging | The lockfile and app versions diverged, and a source-only test could miss missing packaged assets. | Align the version, rebuild the icon and tray artwork, compare distributed files with build output and exercise the archive via the packaged smoke test. |

## Reproduction

Run these commands on Windows x64 from a clean checkout with Node 24. Quit any running development copy before creating the installer.

```powershell
npm ci
npm run typecheck
npm run build
npm test
npm run test:app
npm run screenshots:ui
npm run dist:win
npm run test:app -- --packaged
```

The app test loads the production main process, its sandboxed renderers and the real filesystem server. It uses a temporary user profile, isolated Documents and Desktop folders, a synthetic image and a loopback HTTP fixture. The preview script uses simulated states and writes PNGs to `artifacts/screenshots`. The installer is created under `release`. Packaging does not publish an installer or create a GitHub release.

## Windows x64 verification

- The combined tree includes main commit `33f1e3b`. TypeScript passed and all 77 automated tests passed with zero skipped.
- Both the source build and packaged archive passed the Electron smoke checks. These included offline OCR on a synthetic “Save Changes” label, reading native cursor position, cancelling and allowing real MCP writes in an isolated directory, typed redirection and Stop. A disposable marker verified Windows encryption, decryption and removal without a cloud key.
- Eleven preview images covered the bar, compact voice view, power menu, mini icon, settings, approvals and overlay. The packaged review app launched separately with a responsive window.
- The x64 installer was extracted and all 2,613 files matched the tested unpacked distribution byte for byte. The installer wrapper adds trailing data outside the embedded 7z archive. No installed copy was overwritten. The interactive setup and uninstall flow remains untested.

## Limits and follow-up checks

- Startup varied with system load. Packaged smoke runs took 6.1 to 21.9 seconds to reach the bar. The first local help round trip took about 44 ms. Cold startup remains worth profiling on a clean machine. These measurements do not establish a percentage speedup.
- Electron 45 emitted deprecation warnings for synchronous safeStorage methods. The vault passed the Windows round trip. Migrate to the asynchronous methods before upgrading to a version that removes the synchronous ones.
- The smoke test never supplies a real cloud key. Voice quality, network latency, key permissions, model availability and billed usage require an account. Use Settings → Models → Test Key before trying a live session. A provider's token count does not determine its remaining account balance.
- Treat wake standby as a live cloud session. Microphone input and screen context may be sent to the selected provider. For private testing, select Offline and use typed commands. Custom instructions are local preferences shared with the model.
- Automated Windows checks read native bounds and inspect UI Automation. They do not exercise every third-party app, mixed-DPI monitor arrangement, physical microphone or driver. To check real input, use a blank unsaved document, try pointer guidance, then use Stop or double Escape and confirm no further input is produced.
- Public demos do not establish identical timing, gesture recognition, visuals or behavior across products. The Windows installer needs a trusted signing certificate for verified publisher identification.
