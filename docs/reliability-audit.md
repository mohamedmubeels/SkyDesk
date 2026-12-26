# SkyDesk reliability continuation — shared project handoff

This is a source-level repair of the existing independent SkyDesk project. Preserve work from both collaborators. Do not use a reset, checkout, or blanket replacement of local changes to apply this handoff. Re-read a file before modifying it, especially `main.cjs`, `screen.cjs`, and `control.cjs`.

## Repairs

1. Physical Windows cursor position is checked against the intended point immediately before input, including after a final observation and accessibility lookup. Window/display geometry, PID, monitor identity, source aspect ratio, and focused-window identity are validated.
2. AI actions use the frame that was actually observed. Changed geometry, expired frames, obstructing SkyDesk overlay, or changed target regions stop the action before dispatch. The click visualization is excluded from grounding captures where possible by hiding it temporarily.
3. Read-only Windows UI Automation validates an explicit accessible control label when supported. An optional expected state (`checked`, `unchecked`, `selected`, `unselected`, `expanded`, `collapsed`) can be verified by observing a transition of the same named control and runtime identity; missing providers or unobservable states are not treated as success.
4. A visual change is evidence of activity, not proof that the requested task succeeded. Title checks are word-based and active-window scoped; a matching title is not proof of a specific URL or file path.
5. Native input checks exact placement, foreground window, held input, and child-window focus before submitting typed text. Partial scroll deltas are not normalized a second time. A successful synthetic modifier release is no longer tracked as outstanding.
6. Non-live hands-free tasks run at most six dispatched actions, ten planning iterations and a ninety-second deadline. Each step observes again. Identical action/scene cycles and repeated unobserved typing/shortcuts are blocked. Only stale pre-dispatch observations may replan automatically; dispatched input is not replayed. Completion requires a separate read-only visual model assessment.
7. Live tool calls are serialized, bounded, de-duplicated, checked against the last delivered frame and interrupted on server cancellation. Live review mode waits for Apply/Cancel/expiry before returning the tool result to the model. On lost tool responses the session stops rather than permitting action replay.
8. Live audio reconnects once after an unexpected disconnect (or server go-away followed by closure). No old audio or actions are replayed. File scans and app resolution run on bounded, cancellable worker threads, not the UI thread. Untrusted file operation names are rejected.
9. `npm run check` now reports the last startup milestone, native exit code, and an independent minimal Electron probe if startup fails. The hidden UI check has an end-to-end watchdog. The normal Electron sandbox is unchanged.

## Automated validation and external blockers

- `npm test`: run the entire suite after merging any concurrent work; it includes new task-runner, review-gate, focus, accessibility, file-worker and transport regression cases.
- `npm run check`: in the current restricted execution environment both SkyDesk and a minimal independent Electron app exit with `0x80000003` before either JavaScript entry point. This is not a passed runtime test. It does not establish the cause on a normal interactive desktop.
- `npm run verify:live`: now performs a credential-free network preflight. The current environment returned `ENOTFOUND` for `generativelanguage.googleapis.com`, so API cases are explicitly blocked/unverified rather than incorrectly reported as credential or model failures. The disposable-window Electron runner encounters the same native startup exception. A blocked Electron runner still exits nonzero. Do not weaken sandboxing to force the check to pass.

## Interactive acceptance checklist (use disposable documents and windows)

| Test | Acceptance criterion |
| --- | --- |
| `npm run check` from ordinary Windows PowerShell | Hidden Electron check exits 0, milestone `passed`. |
| `npm run verify:live` with an authorized Gemini API key | Text, audio, image and live websocket checks report actual results; disposable native window checks pass. |
| 100%, 125%, 150%, 200% display scaling | Small named controls are hit correctly; screenshot coordinates and cursor agree. |
| Multiple monitors, including one left/above the primary | Coordinate edges map correctly; unplugging/moving a display blocks stale input, never redirects to primary. |
| Browser, Notepad, File Explorer, Windows Settings | Click, right-click, double-click, scroll, typing, drag and shortcut actions are correct. Verify UIA state through a checkbox/radio/expander where the app provides it. |
| Window move, modal dialog, user mouse movement, screen changes | No input is delivered against stale geometry or another foreground window; UI reports the reason. |
| Review Apply/Cancel/expiry | Exactly one approved action; cancel/expiry send none; model gets the actual review outcome. |
| Multi-step task | Each action receives a fresh observation; blocked/uncertain completion is reported, not retried blindly. |
| Emergency stop, interruption, loss of network | No new queued action is dispatched; no held synthetic button remains; reconnect does not replay commands. |
| File search and application launch | Floating UI stays responsive, cancellation stops unresolved lookups, and result messages distinguish requested launch from confirmed state. |
| Installer | Build and install only after the interactive startup and desktop checks pass; confirm worker and accessibility code are packaged. |

Record exact task counts, correct-target counts, failures and display configurations before stating an empirical success rate. Offline unit and browser tests are not a live Windows task accuracy benchmark. UI Automation providers differ between applications, and visual verification is not proof of hidden effects such as clipboard content or network submission. No Git history, settings, credentials, or installed binaries were intentionally replaced by these changes.

## Target grounding follow-up

- Named click, double-click, right-click and click-to-type targets now use bounded, read-only UI Automation lookup in the hit window if the visual estimate does not match. Only a unique, nearby, enabled actionable control with the correct label, process, visible bounds, clickable point and confirmed runtime identity can correct the point. Both the preview and mouse executor use that physical point. A replacement or disabled control is rejected at final preflight.
- When no usable UIA identity exists, the normal Gemini text and Live workflows use the configured key for one cropped, higher-resolution visual localization request (10-second request timeout). Crop-relative coordinates map back into physical screen coordinates; the hit window, visibility, frame freshness and any available UIA label are rechecked. An ambiguous or missing target stops the action instead of guessing. This uses an additional API call for visually grounded actions, so latency and quota use can increase.
- Live rejected stale observations trigger a fresh frame before another action; the live turn has a separate 12-failed-attempt cap in addition to the existing 12 dispatched-action cap. Skipped or canceled reviews are not counted as dispatched input.
- `grounding.test.cjs` covers unique correction, wrong process, duplicate labels, disabled/out-of-bounds targets, changing identities, mixed-scale negative-origin mapping, the crop request and the actual corrected point passed to a mocked desktop executor. Actual Windows UIA providers and live Gemini responses still require interactive testing. Exact-name matching can reject valid controls whose accessible names differ from visible labels; duplicate labels that already match a predicted hit still need contextual visual validation in future work.
