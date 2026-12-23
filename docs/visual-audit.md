# SkyDesk Visual Audit & Reference Comparison

- **Branch:** `antigravity/website` (based on local checkpoint `8412e08`)
- **Worktree:** `C:\Users\mubee\Downloads\SkyDesk-Web`
- **Owned files modified/created:** `website/index.html`, `website/styles.css`, `website/demo.js`, `docs/visual-audit.md`
- **Inspection date:** December 23, 2026
- **Public reference:** `https://openai.com/index/meet-skydive/` (HTTP 200, title: `Meet Skydive | OpenAI`, inspected at `1280x900` desktop viewport; no CAPTCHA or login wall).
- **Inspection limit:** Embedded Vimeo/YouTube video players rendered a dark overlay box in the webview, so mid-playback video annotation frames were not verified directly; observations cover the rendered editorial page, hero frosted-bar visual (`final_step_49.png`), looping hero animation states, inline static figures, and architecture diagram.

---

## 1. Side-by-Side Visual & UX Comparison

| Dimension | Public Skydive Reference (`openai.com/index/meet-skydive/`) | SkyDesk Windows Preview (`bar.html`, `ui.css`, `pointer.html` @ `8412e08`) | Updated SkyDesk Website (`website/`) |
| --- | --- | --- | --- |
| **Page / Backdrop** | Pure `#FFFFFF` single-column editorial layout, minimalist top header, tight-tracked grotesque H1 (`Meet Skydive`), centered subtitle, subtle gray pause button at bottom-right of hero canvas. | Standalone transparent frameless Electron bar centered near top of primary display (`580px` wide expanded, `86x86px` compact orb). | Clean editorial `#FFFFFF` light / `#0C0F16` dark layout (`color-scheme: light dark`), skip link, primary nav, responsive hero grid, sky-horizon stage (`@container` responsive). |
| **Command Bar Surface** | Frosted white translucent capsule (`Control computer`) with very soft wide ambient drop shadow and delicate inner glass bevel; line-art mic icon on right when idle. | Frosted white-blue pill (`#fff` → `#f1f5fc`), blue/cyan/violet rounded-square orb (`➤`) on left, `↺`, `⚙`, bordered waveform pill, and dark circular `↑` button. | Mirrors SkyDesk Windows pill identity with frosted glass surface, `backdrop-filter: blur(14px)`, accessible `3:1+` boundaries, crisp inline SVG icons, and `@media (forced-colors: active)` fallbacks. |
| **Voice / Waveform Control** | Idle mic transitions to active 4-bar vertical charcoal waveform next to a solid black circular Stop button (`■`). Real-time bidirectional voice. | Button renders raw Unicode blocks (`▂▅▇▅▂`) in `#56477a`, flips pink (`#ffeef1` / `#b31942`) with `breathe` animation while recording WAV until second tap or 20s timeout. | Dedicated 5-bar rounded vector waveform pill with compositor-only `scaleY` animation gated inside `@media (prefers-reduced-motion: no-preference)`; `aria-pressed` updates clearly alongside shape/text state. |
| **Captions & Status** | Minimalist active caption/status feedback tied to live execution and speech. | High-contrast dark output panel (`#101116`, white text) below bar. Displays `"Working…"` and full reply; no separate caption vs. reply distinction. | High-contrast dark caption strip (`role="status"`, `aria-live="polite"`, `aria-atomic="true"`) pairing icon + state badge (`Ready`, `Listening (sim)`, `Pointing (sim)`, `Stopped`, `Done (sim)`) with readable text. |
| **Stop & Interruption** | Prominent circular black Stop button plus immediate human override on physical mouse/keyboard input. | `#action` toggles `↑` → `■` during recording/API request and `Esc` cancels; however, `speechSynthesis` plays *after* `working(false)` resets `■` back to `↑`. | Dual Stop controls: bar action button swaps `↑` → `■`, explicit toolbar `Stop` button stays visible (WCAG 2.2.2), and `Esc` immediately halts timers, pointer animations, highlights, and closes history with focus restore. |
| **Pointer & Visual Overlays** | Solid black angled arrow with crisp white outline hovering/clicking real app windows (Notes, spreadsheets, video/3D editors) with annotations and tooltips. | Click-through `pointer.html` window draws `#111216` white-outlined SVG arrow; animates `left`/`top` along one hardcoded 3-point curve for `1700ms`. | Same crisp `#111216` white-outlined arrow SVG animated via GPU-composited `transform: translate3d(...)` with `(3, 3)` hotspot offset, gliding to mock **Notes**, **Google Sheets**, and **Paint** cards with high-contrast target highlight rings. |
| **Compact / Orb Mode** | Small glowing scalloped blue cloud emblem in sidebar (`Open Skydive` tooltip) and macOS dock tile (`Skydive`). | Rounded-square blue/cyan/violet orb (`➤`) collapses bar to `86x86px` (`#orb`). | Independent rounded-square SkyDesk orb collapses/expands the simulated command bar (`aria-expanded`, `aria-controls`). |
| **Reduced Motion** | Hero animation exposes an explicit circular Pause `[||]` control at bottom-right. | `pointer.html` and `ui.css` (`@keyframes breathe`) ignore `prefers-reduced-motion`; prior `website/index.html` used `duration: 1` ms which flashed and reset immediately. | All waveform and pointer motion stops under `prefers-reduced-motion: reduce`; pointer snaps immediately to target, highlight outline stays visible, and step captions stay readable (`>= 1200ms` per step) until complete, `Stop`, or `Esc`. |
| **Accessibility & Keyboard** | Minimal controls with clear contrast; editorial links and audio player. | `#history`, `#gear`, `#voice`, `#action` rely on `title` + Unicode glyphs with no `aria-label`, `aria-expanded`, or `aria-pressed`. | Native `<button>`, skip link (`clip-path` hidden until `:focus-visible`), explicit `<label>`, `aria-label`, `aria-expanded`, `aria-pressed`, `aria-disabled`, `>= 2px` `:focus-visible` outlines, and `40px+` touch targets (`44px+` on coarse pointers). |

---

## 2. Key Differences Remaining (Intentional & Pending)

1. **Brand identity (intentional):** SkyDesk keeps its independent Windows identity (blue/cyan/violet rounded-square orb with vector arrow and sky-horizon canvas) instead of copying OpenAI's wordmark, logo, or scalloped-cloud icon.
2. **Real-time desktop & audio scope:** Public Skydive streams live video + duplex voice and executes real computer actions. This `website/` is strictly a **simulated HTML/CSS/JS preview** — zero microphone access, zero API keys, zero screen capture, zero real app launches, zero external network assets or telemetry.
3. **Prior `website/index.html` flaws fixed:**
   - Replaced empty gradient hero box with realistic mock **Notes**, **Google Sheets**, and **Paint** preview cards so the pointer lands on meaningful targets.
   - Replaced raw Unicode glyphs (`↺`, `⚙`, `▂▅▇▅▂`, `●` mismatching `bar.html`'s `↑`) and full-width ideographic spaces (`　`) with inline SVGs and flexbox spacing.
   - Added simulated voice waveform, live caption strip, typed command routing (`demo cursor`, `open Paint`, `open Google Sheets`, `open Chrome`, free-text simulated reply), session history popover with Clear + focus restore, compact orb toggle, explicit `Stop` button, and `Esc` cancel.
   - Fixed reduced-motion flash-reset bug, mobile `"Talk or type"` placeholder truncation at `360px`, table caption clipping inside mobile horizontal scroll container, and skip-link rendering overlap during tall-element scroll captures.
   - Added strict offline-safe CSP (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'`).

---

## 3. UI Recommendations for Codex (`codex/windows` — Not Modified Here)

1. Replace Unicode `▂▅▇▅▂`, `↺`, `⚙`, `↑` in `bar.html` with inline SVGs matching `website/index.html` and add `aria-label`, `aria-expanded`, `aria-controls`, and `aria-pressed`.
2. Switch `pointer.html` animation from `left`/`top` to GPU-composited `transform: translate3d(...)`, account for the `(3, 3)` SVG arrow tip hotspot, and respect `prefers-reduced-motion: reduce`.
3. Keep the `■` Stop button active while `speechSynthesis` is reading a voice answer aloud (currently resets to `↑` immediately after `desk.ask` resolves).
4. Add a `<meta http-equiv="Content-Security-Policy">` tag to `pointer.html` (moving its inline `<script>` to an external file) and remove `'unsafe-inline'` from `bar.html`'s `style-src`.
5. Soften the `box-shadow` clipping margin in `ui.css` mini mode (`14px` padding vs. `17px` shadow reach).

---

## 4. Verification Results

Verified with headless Chrome via Playwright (`file://` URL, all `http(s)` requests aborted, zero page errors, zero console/CSP errors):

- **Responsive overflow & bar integrity:** Passed at `320×740`, `360×760`, `390×844`, `768×1024`, `1280×800`, and `1440×900` (`scrollWidth <= innerWidth`, `#action-btn` unclipped inside `#command-form`).
- **Voice + caption + pointer + Stop:** Passed — `#voice-btn` toggles `aria-pressed="true"`, caption enters `listening`, action button swaps to Stop (`■`), pointer tip `(x+3, y+3)` lands inside `#target-notes`, and `#stop-control` immediately halts timers, highlights, and caption state (stays `stopped` after `2100ms`).
- **Presets & typed commands:** Passed — `Open Paint` completes and logs history; typing `open Google Sheets` + `Enter` targets Sheets; `Esc` cancels immediately.
- **Compact orb & history popover:** Passed — `#orb-toggle` collapses/expands `#command-input` (`aria-expanded`), `#history-toggle` displays entries, `Esc` closes and restores focus to `#history-toggle`, and `Clear` empties the log.
- **Keyboard navigation:** Passed — 16 sequential `Tab` stops checked; every focused element exposed a visible outline `>= 2px`.
- **Reduced motion (`prefers-reduced-motion: reduce`):** Passed — `0` running animations on `.wave-bar` elements and `0` running animations on `#sim-pointer`; caption remained readable (`data-state="pointing"`) and `Esc` stopped cleanly.
- **Dark mode (`prefers-color-scheme: dark`):** Verified visually via screenshot; crisp contrast and legible surfaces across hero, stage, table, and cards.

### Screenshot Evidence (Stored Outside Repo to Keep Branch Scoped)

To respect strict ownership (`website/` and `docs/visual-audit.md` only), screenshots were saved outside git in the Antigravity session folder:
- Public Skydive reference: `C:\Users\mubee\.gemini\antigravity\brain\3c17f9c2-526f-4a3e-948f-6c1f556f41bc\browser_evidence\5d0c0d94-34e9-419e-aa7b-021f286d1688\final_step_49.png`
- Before (old `website/index.html`):
  - `...\scratch\before-desktop.png` (`1280×800`)
  - `...\scratch\before-mobile.png` (`390×844`)
- SkyDesk Electron bar shell (`bar.html`):
  - `...\scratch\skydesk-bar-app.png` (`640×320`)
- After (updated `website/`):
  - `...\scratch\after-desktop-idle.png` (`1280×800`, light)
  - `...\scratch\after-desktop-voice-listening.png` (`1280×800`, listening state)
  - `...\scratch\after-desktop-active.png` (`1280×800`, pointing to Notes)
  - `...\scratch\after-desktop-dark.png` (`1280×800`, dark mode)
  - `...\scratch\after-mobile-360.png` (`360×760`, light)
  - `...\scratch\after-mobile-360-active.png` (`360×760`, active pointing)
  - `...\scratch\after-reduced-motion.png` (`1280×800`, `prefers-reduced-motion: reduce`)

*(Full base directory: `C:\Users\mubee\.gemini\antigravity\brain\3c17f9c2-526f-4a3e-948f-6c1f556f41bc\scratch\`)*

---

## 5. Merge Handoff Note for `phase.test.cjs` (Owned by Codex)

`phase.test.cjs` was **not edited** on this branch because it belongs to Codex. Note that lines `48–55` still assert against the old minimal single-`span` mockup (`page.click('button')` + `page.innerText('span') === 'Demo cursor'` / `'Talk or type'`), which will fail after merging the upgraded `website/`. Suggested replacement snippet for Codex:

```js
await open('website/index.html')
for (const width of [360, 1280]) {
  await page.setViewportSize({ width, height: 760 })
  await page.click('[data-scenario="cursor"]')
  await page.waitForSelector('#target-notes.is-targeted')
  await page.keyboard.press('Escape')
  assert.equal(await page.getAttribute('#caption-strip', 'data-state'), 'stopped')
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
}
```
