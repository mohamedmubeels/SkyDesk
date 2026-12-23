# SkyDesk Visual Audit & Reference Comparison

- **Branch:** `antigravity/website` (common base: `8412e08`, prior website checkpoint: `fcca1fb`)
- **Worktree:** `C:\Users\mubee\Downloads\SkyDesk-Web`
- **Owned files on branch:** `website/index.html`, `website/styles.css`, `website/demo.js`, `docs/visual-audit.md`
- **Audit updated:** December 23, 2026
- **Public reference:** `https://openai.com/index/meet-skydive/` (HTTP 200, title: `Meet Skydive | OpenAI`, inspected at `1280×900` desktop viewport; no CAPTCHA or login wall).
- **Windows desktop snapshots compared:**
  - **`SkyDesk-Web` (`8412e08` snapshot):** initial desktop shell (`bar.html`, `ui.css`, `ui.js`, `pointer.html`, `main.cjs`, `logic.cjs`, `bridge.cjs`, `phase.test.cjs`).
  - **`SkyDesk-Rebuild` (`codex/windows`, read-only reference):** expanded Windows preview (`bar.html`, `ui.css`, `ui.js`, `pointer.html`, `orb.svg`, `main.cjs`, `agent.cjs`, `screen.cjs`, `control.cjs`, `logic.cjs`, `bridge.cjs`, `phase.test.cjs`, `HANDOFF.md`).

---

## 1. Inspection Scope, Grounding & Verification Legend

To keep this audit strictly factual, every observation across the 13 dimensions below is tagged with its verification basis:

| Tag | Meaning & Evidence Basis |
| --- | --- |
| **Verified** | Directly observed and measured in static artifacts and source files: `final_step_49.png` (`1280×900` editorial Skydive hero capture), `skydesk-bar-app.png` (`640×320` Electron bar capture), `SkyDesk-Web` (`8412e08`) and `SkyDesk-Rebuild` (`codex/windows`) source code, updated `website/` (`index.html`, `styles.css`, `demo.js`), and Playwright DOM/layout/style audits. |
| **Estimated / Unverified** | Visual approximations from rendered pixels (e.g., Skydive hero pill dimensions or font weights in `final_step_49.png` where page CSS was not extracted verbatim) **and all mid-playback states inside embedded Skydive video players**. In headless inspection, Vimeo/YouTube players on `openai.com/index/meet-skydive/` rendered a dark overlay box, so mid-playback waveform motion, active thinking/working spinners, live video captions/tooltips, cursor easing curves, and interaction latencies inside Skydive videos are **not directly verified** and are explicitly marked as estimates/uncertainties. |

---

## 2. All 13 Visual & UX Dimensions

### Dimension 1 — Typography and Font Weights

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Sans-serif grotesque editorial display (`Meet Skydive`) with tight negative tracking, medium/regular body subtitle (`Use your computer at the speed of thought.`), muted date eyebrow (`December 14, 2026`), and medium-weight muted placeholder/label (`Control computer`) inside the hero pill. Exact computed font-family stack, pixel sizes, and numeric weights are not extracted from live CSS in `final_step_49.png`. | **Verified** (visual hierarchy in `final_step_49.png`); **Estimated / Unverified** (exact computed font-family, `px` sizes, and weights). |
| **SkyDesk Windows (`8412e08` & `codex/windows`)** | `body { font: 15px/1.45 "Segoe UI", sans-serif; color: #191e29; }` (`ui.css:2`). `input` uses `font-weight: 500` (`ui.css:8`), `button` uses `font-size: 19px` (`ui.css:6`), `#voice` switches to `12px system-ui` (`ui.css:11`), `output` uses `font-weight: 500` (`ui.css:16`), and `section button` uses `14px` (`ui.css:17`). `codex/windows` adds `13px` for `#sharing` (`ui.css:25`), `#shortcuts` (`ui.css:39`), and `#settings p` (`ui.css:42`). | **Verified** (`ui.css` in both snapshots). |
| **SkyDesk Website (`website/`)** | Body stack `"Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, sans-serif` (`styles.css:89`), `1rem` (`16px`) / `1.5` line-height. `.hero-title` scales fluidly `clamp(2.25rem, 1.4rem + 3.4vw, 5.1rem)` (`36px–81.6px`), `font-weight: 600`, `line-height: 1.02`, `letter-spacing: -0.055em` (`styles.css:303–310`). Section `h2` uses `clamp(1.45rem, 1.15rem + 1.2vw, 2.1rem)` (`styles.css:385–390`). Monospace `ui-monospace, "Cascadia Code", Consolas, monospace` used for `code` (`0.9em`), `kbd` (`0.85em`), and `.release-specs dd` SHA-256/version text (`styles.css:113–130, 1457–1461`). | **Verified** (`website/styles.css`). |

---

### Dimension 2 — Backgrounds and Gradients

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Pure `#FFFFFF` editorial page backdrop (`final_step_49.png`). Behind the centered hero pill (`Control computer`), a very subtle pale neutral radial ambient halo/shadow sits on white with no multi-stop sky gradient. | **Verified** (`final_step_49.png`); **Estimated / Unverified** (exact CSS radial opacity values and any colored hero video backgrounds inside embedded players). |
| **SkyDesk Windows (`8412e08` & `codex/windows`)** | Frameless `transparent: true` Electron `BrowserWindow` (`main.cjs:26`). `main` surface uses `linear-gradient(165deg, #fff, #f1f5fcf7)` (`ui.css:3`). `#orb` uses `radial-gradient(at 75% 5%, #72f6ff, #3175ff 46%, #5635cb 86%)` in `8412e08` (`ui.css:10`); `codex/windows` overrides `#orb` in `ui.css:45` with `orb.svg` (`linearGradient` `#61faff` → `#367bff` → `#4527c4`, `stroke="#8acaff"`). | **Verified** (`ui.css`, `orb.svg`, `skydesk-bar-app.png`). |
| **SkyDesk Website (`website/`)** | Light mode `--bg: #ffffff`, `--bg-subtle: #f4f6fb`, `--surface-glass: rgba(255, 255, 255, 0.92)` (`styles.css:3–7`). Dark mode (`@media (prefers-color-scheme: dark)`): `--bg: #0c0f16`, `--bg-subtle: #141925`, `--surface-glass: rgba(22, 28, 40, 0.94)` (`styles.css:42–46`). Stage backdrop combines two horizon radial blooms (`--stage-grad-1`, `--stage-grad-2`) over `--stage-base: linear-gradient(155deg, #6998e6 0%, #99c6fa 52%, #d5eeff 100%)` in light mode and `#162441 → #1d3560 → #234978` in dark mode (`styles.css:31–33, 70–72, 422–430`). | **Verified** (`website/styles.css`). |

---

### Dimension 3 — Floating Assistant Bar

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Centered full-pill capsule in `final_step_49.png` containing left-aligned `Control computer` placeholder and right-aligned line-art microphone icon. Visually estimated ~`480–540px` wide × `64–76px` tall (`999px` pill radius) with no left orb button or separate history/settings icons in the idle hero frame. | **Verified** (layout & single-mic visual in `final_step_49.png`); **Estimated / Unverified** (exact `px` width/height and active expanded toolbar geometry during video playback). |
| **SkyDesk Windows (`8412e08` & `codex/windows`)** | Centered horizontally near top of active display workArea (`y = area.y + 12`, `logic.cjs:3`). Bounds fixed to `580px` width and `94–450px` height (`main.cjs:64` in `8412e08`; `main.cjs:103` in `codex/windows`). `body` adds `14px` outer padding (`ui.css:2`), leaving `552px` inner `main` width (`border-radius: 29px`), `10px` form padding, `6px` flex gap, `38px` button heights (`ui.css:3–6`). `8412e08` has 5 controls (`#orb`, `#prompt`, `#history`, `#gear`, `#voice`, `#action` = 5 buttons + input); `codex/windows` inserts `#screen` (`18×18` monitor SVG) before `#history` (`bar.html:7`). | **Verified** (`main.cjs`, `logic.cjs`, `bar.html`, `ui.css`, `skydesk-bar-app.png`). |
| **SkyDesk Website (`website/`)** | `.bar-dock` spans `width: min(100%, 38rem)` (`608px` max) centered above `.mock-desktop` (`styles.css:432–441`). `.command-bar` uses `border-radius: 2rem` (`32px`), `padding: 0.55rem` (`0.35rem` at `@container (max-width: 28rem)`), `gap: 0.4rem` (`0.2rem` compact mobile) (`styles.css:444–456, 1154–1157`). Controls: `#orb-toggle` (`2.55rem`), `#command-input`, `#history-toggle` (`2.35rem`), `#voice-btn`, `#action-btn` (`2.55rem` circle). | **Verified** (`website/index.html`, `website/styles.css`). |

---

### Dimension 4 — Compact Idle Icon

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | On the editorial page, a subtle circular pause button sits at bottom-right of the hero canvas (`final_step_49.png`). The Skydive compact launcher/dock identity (scalloped blue cloud emblem with `Open Skydive` / `Skydive` macOS dock appearance in reference figures) is distinct from SkyDesk's vector arrow orb. | **Verified** (`final_step_49.png` pause button & static page figures); **Estimated / Unverified** (exact compact widget transition animation in video). |
| **SkyDesk Windows (`8412e08` & `codex/windows`)** | Collapses to `86×86px` window bounds (`main.cjs:64` / `103`), computed from `.mini main { width: 58px }` + `14px` body padding on all sides (`ui.css:2, 20`) and `10px` form padding around `#orb` (`38×38px`, `border-radius: 12px`, `ui.css:6, 10, 21`). Auto-collapses after `6000ms` idle (`ui.js:15` in `8412e08`; `ui.js:64` in `codex/windows`, where `codex/windows` additionally blocks collapse if `#pin` is checked, `speaking` is true, `source` is shared, or `#picker` is open). | **Verified** (`ui.css`, `ui.js`, `main.cjs`). |
| **SkyDesk Website (`website/`)** | Clicking `#orb-toggle` calls `setCompact(true)`, stopping any active/error run, adding `.is-compact` (`width: auto`, hiding `#bar-controls`), setting `aria-expanded="false"`, and emitting `data-state="compact"` (`○ Compact`) (`demo.js:381–401`). `#orb-toggle` measures `2.55rem × 2.55rem` (`40.8px`), `2.25rem` (`36px`) at `@container (max-width: 28rem)`, and `2.75rem` (`44px`) on `@media (pointer: coarse)`, `border-radius: 0.8rem` (`styles.css:498–510, 1159–1163, 1509`). No unexpected auto-collapse timer runs on the web demo so keyboard/screen-reader users keep predictable control. | **Verified** (`website/styles.css`, `website/demo.js`). |

---

### Dimension 5 — Listening Interface

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Idle hero shows only a right-side microphone icon (`final_step_49.png`). Mid-playback continuous duplex listening layout (4-bar charcoal waveform alongside a black circular Stop button) is known only conceptually from page descriptions/diagrams; real-time audio level responsiveness and transition frames inside embedded video players are **unverified**. | **Verified** (idle mic in `final_step_49.png`); **Estimated / Unverified** (mid-playback active listening layout, transitions, and duplex visual states). |
| **SkyDesk Windows (`8412e08` & `codex/windows`)** | Clicking `#voice` activates `#voice.live` (`color: #b31942; background: #ffeef1; animation: breathe 1s infinite alternate`, `@keyframes breathe` `box-shadow: 0 0 0 3px #da204022`, `ui.css:12–13`) and records WAV (`16000 Hz` `AudioContext`, `20000ms` max). `8412e08` shows caption `'Listening · Tap the waveform again to send'` (`ui.js:128`). `codex/windows` adds `max-width: 50px` on `#voice.live` (`ui.css:31`), optional RMS VAD (`rms > 0.018` sampled every `60ms`, auto-stop after `900ms` post-speech silence, or cancel after `8500ms` no speech, `ui.js:196–210`), and caption `'Listening · Pause to send · ■ stops'` when VAD/conversation mode is active (`ui.js:214`). | **Verified** (`ui.css`, `ui.js` in both snapshots). |
| **SkyDesk Website (`website/`)** | `#voice-btn` toggles `aria-pressed="true"` and `aria-label="Stop simulated voice"` (`demo.js:309–313`), switching to `--danger` (`#9f1239` light / `#fda4af` dark) on `--danger-bg` (`#fff1f4` / `#3b1220`) with `--danger-border` (`styles.css:577–581`). `#caption-strip` switches to `data-state="listening"` (`◉ Listening (sim)` badge) and `#action-btn` switches to Stop (`■`). Never touches `getUserMedia`. | **Verified** (`website/styles.css`, `website/demo.js`). |

---

### Dimension 6 — Working Animation

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Static `final_step_49.png` is idle (`Control computer`). Any mid-playback thinking/processing spinner, pulse, or progress bar inside embedded Skydive video players was obscured by the dark player overlay and is **not verified**. | **Estimated / Unverified** (mid-playback thinking/working indicators inside Skydive video). |
| **SkyDesk Windows (`8412e08` vs. `codex/windows`)** | **`8412e08` (`SkyDesk-Web`):** No animated progress indicator; `working(true)` only sets `busy = true`, swaps `#action` text `↑` → `■`, and sets `output` text to static `'Working…'` (`ui.js:41–45, 70`).<br>**`codex/windows` (`SkyDesk-Rebuild`):** Adds `working(true)` disabling `['screen', 'history', 'gear']` (`ui.js:91–96`) **plus** an animated progress bar in `ui.css:32–35`: `body:has(#action[title="Stop"]) form:after` (`bottom: 2px; left: 10%; height: 2px; width: 30%; background: linear-gradient(90deg, transparent, #477bff, transparent); animation: progress 1.2s ease-in-out infinite alternate` translating `160%`), explicitly cleared under `@media (prefers-reduced-motion: reduce) { *, :after { animation: none !important; } }`. | **Verified** (`ui.js`, `ui.css` in both snapshots). |
| **SkyDesk Website (`website/`)** | Dedicated `data-state="working"` step (`◌ Working (sim)` badge in deep teal/blue `#0369a1` with `#ffffff` text) sets `.command-bar.is-working` (`demo.js:305–307, 433`). `styles.css:462–484` renders a bottom `2.5px` accent bar (`::after`) driven by GPU-composited `transform: translateX(...) scaleX(...)` (`@keyframes bar-progress 1.2s ease-in-out infinite alternate`) gated strictly inside `@media (prefers-reduced-motion: no-preference)`. | **Verified** (`website/styles.css`, `website/demo.js`). |

---

### Dimension 7 — Black Assistant Cursor

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Solid black angled pointer arrow with crisp white outline targeting real app windows in static/article visuals. Exact easing curve, pixel dimensions, and travel duration during video playback are **estimates/uncertainties**. | **Verified** (solid black arrow + white outline motif); **Estimated / Unverified** (exact dimensions, bezier curve, and playback duration). |
| **SkyDesk Windows (`8412e08` vs. `codex/windows`)** | Both use click-through frameless `pointer.html` (`focusable: false, skipTaskbar: true`, `setIgnoreMouseEvents(true)`, `main.cjs:40–42`) rendering `34px`-wide SVG (`viewBox="0 0 34 40"`, `fill="#111216"`, `stroke="white"`, `stroke-width="2.4"`, `filter: drop-shadow(0 3px 4px #0005)`).<br>- **`8412e08` (`pointer.html:9`):** Single hardcoded `demo cursor` WAAPI keyframe path (`15%,72%` → `45%,31%` → `73%,53%`) over `1700ms` (`cubic-bezier(.3,0,.2,1)`) animating `left`/`top`; no hotspot offset and no `prefers-reduced-motion` guard.<br>- **`codex/windows` (`pointer.html:6–14`, `screen.cjs:33–44`):** Targeted `point` mode receives DIP-mapped coordinates (`screen.screenToDipPoint`, `screen.cjs:34`), animates `left`/`top` to `(point.x - 3)px, (point.y - 3)px` from `25%,65%` in `480ms ease-out` (compensating for the `(3,3)` SVG tip), and keeps the `1700ms` 3-point curve when `point` is omitted (`demo cursor`). Still uses layout-triggering `left`/`top` and lacks `prefers-reduced-motion`. | **Verified** (`pointer.html`, `screen.cjs`, `main.cjs` in both snapshots). |
| **SkyDesk Website (`website/`)** | Same `34×40` SVG path (`fill="#111216"`, `stroke="#ffffff"`, `stroke-width="2.4"`, `width: 2.15rem`, `height: 2.5rem`, `drop-shadow(0 4px 6px rgba(0, 0, 0, 0.38))`, `styles.css:1053–1062`). Animated solely via GPU-composited `transform: translate3d(x, y, 0)` with `POINTER_HOTSPOT_X = 3`, `POINTER_HOTSPOT_Y = 3`, `720ms` `cubic-bezier(.25, .1, .2, 1)` WAAPI tween (`demo.js:40–41, 263–300`). Under `prefers-reduced-motion: reduce`, skips WAAPI and snaps directly (`demo.js:280–283`). | **Verified** (`website/index.html`, `website/styles.css`, `website/demo.js`). |

---

### Dimension 8 — Voice Waveform

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Reference diagrams/figures depict a 4-bar vertical charcoal waveform inside the active voice pill beside a black circular Stop button. Live audio-reactive bar heights and frame rates inside embedded video playback are **unverified estimates**. | **Verified** (4-bar concept in static page descriptions/diagrams); **Estimated / Unverified** (exact bar widths/heights and live video amplitude behavior). |
| **SkyDesk Windows (`8412e08` & `codex/windows`)** | `#voice` button renders a static 5-character Unicode block string `▂▅▇▅▂` (`bar.html:9` / `10`) styled at `12px system-ui` in `#56477a` (`ui.css:11`). During recording (`.live`), button color/bg pulse (`breathe`) rather than animating individual bars. `codex/windows` caps `.live` width at `max-width: 50px` (`ui.css:31`). | **Verified** (`bar.html`, `ui.css`, `skydesk-bar-app.png`). |
| **SkyDesk Website (`website/`)** | 5 dedicated vector `.wave-bar` `<span>` bars (`0.17rem` wide, `99px` radius, `0.14rem` gap, base heights `0.38rem`, `0.72rem`, `1rem`, `0.68rem`, `0.38rem` inside a `1.05rem`-tall container, `styles.css:583–602`). When `#voice-btn[aria-pressed="true"]` under `prefers-reduced-motion: no-preference`, animates `transform: scaleY(0.45 → 1.1)` over `0.9s ease-in-out infinite` with `0s, 0.12s, 0.24s, 0.36s, 0.48s` stagger (`styles.css:604–615`). Forced-colors sets `background: CanvasText` (`styles.css:1568–1570`). | **Verified** (`website/index.html`, `website/styles.css`). |

---

### Dimension 9 — Captions

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Static editorial hero has only the pill prompt (`Control computer`). Mid-playback live caption placement, tooltip styling, and spoken-transcript formatting inside embedded Skydive video players are **estimated / unverified**. | **Estimated / Unverified** (mid-playback caption/tooltip visuals in embedded videos). |
| **SkyDesk Windows (`8412e08` & `codex/windows`)** | Single `<output>` element below the form (`8412e08`: `<output hidden aria-live="polite">`; `codex/windows`: `<output role="status" hidden aria-live="polite">`, `bar.html:25`). Styled `background: #101116; color: white; font-weight: 500; border-radius: 20px; padding: 12px 16px; max-height: 126px; overflow: auto` (`ui.css:15–16`). Mixes transient status (`Listening…`, `Working…`, `Checking target…`), error messages, and full Gemini answers/Source URLs in one box. | **Verified** (`bar.html`, `ui.css`, `ui.js` in both snapshots). |
| **SkyDesk Website (`website/`)** | Dedicated `#caption-strip` (`role="status"`, `aria-live="polite"`, `aria-atomic="true"`) on `--caption-bg` (`#11131a` light / `#090b10` dark) with `border: 1px solid rgba(255,255,255,0.22)` and `border-radius: 1rem` (`styles.css:660–672`). Pairs high-contrast `.caption-badge` (`>= 4.5:1` across all 10 `data-state` values: `idle`, `compact`, `listening`, `instruction`, `working`, `pointing`, `review`, `done`, `stopped`, `error`) with `#caption-text` and contextual `#error-retry-btn` (`index.html:154–161`, `styles.css:674–751`, `demo.js:54–65, 204–210`). Also separates `#sim-sharing` (`Sharing · Google Sheets (sim)`) above the caption strip. | **Verified** (`website/index.html`, `website/styles.css`, `website/demo.js`). |

---

### Dimension 10 — Settings and Conversation History

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Not shown in `final_step_49.png`; exact Skydive settings drawer or history UI details in video playback are **unverified**. | **Estimated / Unverified** (settings/history UI in Skydive). |
| **SkyDesk Windows (`8412e08` vs. `codex/windows`)** | **`8412e08` (`bar.html:12–15`, `ui.js:25–40, 74–75`):** `#settings` has only password input `#secret`, `Use key` (`#save`), and `Quit SkyDesk` (`#quit`). `#past` renders up to `20` UI turns (`log.length = Math.min(20, log.length)`), with no main-process multi-turn API history.<br>**`codex/windows` (`bar.html:13–24`, `ui.js:5–48, 84–90, 132–133`, `main.cjs:100, 113, 155`, `agent.cjs:21–22`):**<br>- `#settings` adds `#shortcuts` status text, 4 checkboxes (`#pin` persisted in `localStorage.stay`, `#automatic` pause-to-send, `#conversation` continuous turn loop, `#web` Google Search grounding), `#monitor` (`Next display` button), plus `#secret`, `#save`, `#quit`.<br>- Adds `#picker` (`<select id="windows">` + `Share` button), `#sharing` pill (`Sharing · <name> ×`), and `#review` (`#proposal`, `#detail`, `#reject` Cancel, `#accept` Apply once).<br>- **History split:** UI `#past` logs up to **20** turns (`ui.js:133`), whereas main-process Gemini `history` keeps up to **8** entries / 4 user-model pairs (`main.cjs:155`, `agent.cjs:22`) and clears `history` whenever `source` changes (`main.cjs:113`) or `search` is enabled (`agent.cjs:37`). | **Verified** (`bar.html`, `ui.js`, `main.cjs`, `agent.cjs` in both snapshots). |
| **SkyDesk Website (`website/`)** | `#history-panel` (`hidden` by default, `aria-expanded` on `#history-toggle`, `max-block-size: 9rem`) stores up to `MAX_HISTORY = 10` simulated turns with a `Clear` button and `Escape` close + focus restore (`index.html:174–182`, `demo.js:42, 341–354, 613–618, 689–692`). `#sim-review` mirrors `TYPE · Google Sheets` with `Cancel` / `Apply once` and `Escape` focus recovery (`demo.js:237–251`). Settings & API key workflow are documented accurately in `#setup` and `#privacy` (with zero real key input on the webpage). | **Verified** (`website/index.html`, `website/styles.css`, `website/demo.js`). |

---

### Dimension 11 — Shadows, Borders, and Glass Effects

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Soft wide ambient drop shadow beneath the white frosted capsule and delicate translucent inner glass highlight/bevel (`final_step_49.png`). Exact CSS `blur`, spread, rgba alpha, and `backdrop-filter` radius are **estimated** from pixels. | **Verified** (soft shadow + inner highlight presence in `final_step_49.png`); **Estimated / Unverified** (exact blur/alpha values). |
| **SkyDesk Windows (`8412e08` & `codex/windows`)** | `main` uses `box-shadow: 0 4px 13px #12244235, inset 0 0 0 1px #14264220` (`ui.css:3`). Because `body` padding is `14px` (`ui.css:2`) while the shadow reaches `4px offset + 13px blur = 17px`, ~`3px` of bottom shadow clips at the transparent window edge (`skydesk-bar-app.png`). `#voice` has `inset 0 0 0 1px #17234524`; `#orb` has `inset 0 1px 4px white, 0 2px 6px #11226555` (removed when `codex/windows` switches `#orb` to `orb.svg` with `stroke="#8acaff"`). `pointer.html` applies `filter: drop-shadow(0 3px 4px #0005)`. | **Verified** (`ui.css`, `pointer.html`, `skydesk-bar-app.png`). |
| **SkyDesk Website (`website/`)** | `.command-bar` uses `background: var(--surface-glass)`, `border: 1px solid var(--border-strong)`, `backdrop-filter: blur(14px)`, and `--shadow-bar: 0 10px 30px rgba(18, 36, 66, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.95)` in light mode (`0 12px 32px rgba(0, 0, 0, 0.52), inset 0 1px 0 rgba(255, 255, 255, 0.08)` in dark mode) (`styles.css:29, 68, 452–455`). Cards and popovers use `--shadow-card` and explicit `1px solid` `--border` / `--border-strong` (`>= 3:1` contrast). `@media (forced-colors: active)` strips shadows/blurs and enforces `1px solid CanvasText` (`styles.css:1532–1571`). | **Verified** (`website/styles.css`). |

---

### Dimension 12 — Interaction Timing

| Interaction / Timer | Public Skydive | `SkyDesk-Web` (`8412e08`) | `SkyDesk-Rebuild` (`codex/windows`) | `website/` Simulation | Status |
| --- | --- | --- | --- | --- | --- |
| **Idle auto-collapse** | Unknown (**Estimate**) | `6000ms` (`ui.js:15`) | `6000ms`, gated by `#pin`/sharing/speaking (`ui.js:64`) | Manual toggle (`#orb-toggle`) | **Verified** (SkyDesk); **Estimated / Unverified** (Skydive). |
| **Max voice recording** | Continuous duplex (**Estimate**) | `20000ms` hard cap (`ui.js:126`) | `20000ms` hard cap (`ui.js:212`) | `900–1100ms` simulated listening step | **Verified** (SkyDesk); **Estimated / Unverified** (Skydive). |
| **VAD silence / no-speech** | Streaming server VAD (**Estimate**) | Not present | `60ms` poll, `rms > 0.018`, `900ms` pause-send, `8500ms` no-speech abort (`ui.js:202–210`) | Deterministic scenario timers | **Verified** (`codex/windows`); **Estimated / Unverified** (Skydive). |
| **Voice breathe / progress loop** | Unknown (**Estimate**) | `#voice.live` `1s` alternate (`ui.css:12`) | `#voice.live` `1s` + progress bar `1.2s` alternate (`ui.css:12, 33`) | `.wave-bar` `0.9s` (`0–0.48s` stagger); `.is-working` `1.2s` (`styles.css:482, 610–614`) | **Verified** (SkyDesk & Website); **Estimated / Unverified** (Skydive). |
| **Pointer travel duration** | Smooth real-time glide (**Estimate**) | `1700ms` `cubic-bezier(.3,0,.2,1)` (`pointer.html:9`); `2800ms` hide timer (`main.cjs:77`) | `480ms ease-out` targeted `point` (`pointer.html:10`), `3500ms` hide (`screen.cjs:54`); `1700ms` `demo cursor` (`pointer.html:13`), `2800ms` hide (`main.cjs:120`) | `720ms` `cubic-bezier(.25,.1,.2,1)` WAAPI (`demo.js:293`); `0ms` snap under `prefers-reduced-motion` | **Verified** (SkyDesk & Website); **Estimated / Unverified** (Skydive). |
| **Reduced-motion step dwell** | Explicit `[||]` hero pause button (`final_step_49.png`) | None | `@media(prefers-reduced-motion:reduce)` disables CSS animations (`ui.css:35`), not `pointer.html` | `Math.max(step.delay, 1200)ms` per step (`demo.js:466`), `0` active animations | **Verified** (`final_step_49.png`, SkyDesk, Website). |
| **Gemini request timeout** | Real-time streaming (**Estimate**) | `25000ms` (`gemini-2.5-flash`, `main.cjs:103–104`) | `30000ms` (`gemini-3.1-flash-lite`, `agent.cjs:24, 35`) | Instant offline simulation (`0ms` network) | **Verified** (`main.cjs`, `agent.cjs`); **Estimated / Unverified** (Skydive). |
| **Action review expiry** | Auto/instant execution (**Estimate**) | Not present | `20000ms` (`ui.js:44`, `screen.cjs:58–59`) | `REVIEW_EXPIRY_MS = 20000` (`demo.js:43, 449–452`) | **Verified** (`codex/windows`, Website); **Estimated / Unverified** (Skydive). |
| **Input injection & post-check** | Native OS driver (**Estimate**) | Not present | Focus wait `130ms`, pre-click `65ms`, drag step `9ms` (`12–90` steps), pre-type `150ms` (`control.cjs:54–80`), post-action bitmap check `300ms` (`screen.cjs:69`) | Simulated `800ms` check -> `1200ms` completion (`demo.js:115–128`) | **Verified** (`control.cjs`, `screen.cjs`, Website); **Estimated / Unverified** (Skydive). |

---

### Dimension 13 — Responsive Layouts

| Surface | Observations & Measurements | Status |
| --- | --- | --- |
| **Public Skydive (`meet-skydive`)** | Single-column editorial desktop page inspected at `1280×900` (`final_step_49.png`). Mobile/tablet breakpoints were not captured in this audit and are **not verified**. | **Verified** (`1280×900` in `final_step_49.png`); **Estimated / Unverified** (narrow mobile/tablet responsive behavior). |
| **SkyDesk Windows (`8412e08` & `codex/windows`)** | Fixed-width `580px` desktop window clamped by `Math.min(area.width, w)` (`logic.cjs:2`) on narrow displays. `ui.css:22` includes one responsive rule `@media(max-width:420px){#history{display:none}form{gap:2px}#voice{padding:0 5px}}`. | **Verified** (`logic.cjs`, `ui.css`). |
| **SkyDesk Website (`website/`)** | Fluid container `width: min(100% - 2rem, 78rem)` (`styles.css:175`).<br>- Header nav wraps cleanly on narrow screens (`360px`) and becomes single-row (`flex-wrap: nowrap`) at `@media (min-width: 48rem)` (`768px`, `styles.css:252–261`).<br>- `.hero-grid` collapses from `1.35fr / 0.9fr` to `1fr` at `@media (max-width: 52rem)` (`832px`, `styles.css:296–301`).<br>- `.capabilities-grid`, `.privacy-grid`, `.examples-grid`, `.setup-grid`, and `.card-grid` collapse to `1fr` at `@media (max-width: 56rem)` (`896px`, `styles.css:1201–1209`).<br>- Stage uses `@container` queries (`container-type: inline-size` on `.stage-frame`): `.mock-desktop` steps from `4` columns → `2` columns at `@container (max-width: 56rem)` → `1` column at `@container (max-width: 34rem)`; at `@container (max-width: 28rem)`, `.voice-label` hides while waveform SVG and `#action-btn` remain unclipped (`styles.css:1128–1178`).<br>- `.table-wrap` scrolls horizontally (`min-width: 40rem`) with external `#table-lead` outside the scroller so the table heading never clips.<br>- Interactive targets enforce `>= 40px` (`2.5rem`–`2.75rem`) and `>= 44px` (`2.75rem`) under `@media (pointer: coarse)` (`styles.css:1503–1517`). | **Verified** (`website/styles.css`, Phase 4 Playwright sweep at `360×760`, `768×1024`, `1280×800`, `1920×1080`, `640×400`, and CSS `zoom: 2` with `scrollWidth <= innerWidth`). |

---

## 3. Intentional Brand, Policy & Scope Differences

1. **Independent SkyDesk branding (intentional):** SkyDesk preserves its original rounded-square cyan/blue/violet orb + vector arrow mark (`orb.svg` / `#orb-toggle`) and sky-horizon stage (`styles.css:31–33`) rather than imitating OpenAI's wordmark or Skydive's scalloped-cloud emblem.
2. **Strict offline web simulation policy (R1, R3, R4):** Unlike Skydive's live video streaming and `SkyDesk-Rebuild`'s real Electron/Gemini/Koffi integration, `website/` is 100% static and offline-safe:
   - Strict CSP (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'`, `index.html:7`).
   - Zero microphone (`getUserMedia`), zero screen capture (`desktopCapturer`/`getDisplayMedia`), zero API keys, zero real app launches, and zero external requests.
3. **Developer-preview release posture (`#download`):** No verified installer is advertised. `#download-config` defaults to `data-release-verified="false"` and `#download-btn` has `aria-disabled="true"` with **no `href`** until `window.SKYDESK_RELEASE_CONFIG` (or `#download-config` attributes) provides `verified: true` and a safe `https://`, `./`, or `/` URL (`demo.js:541–602`).
4. **Phase 2 & Phase 3 parity summary:**
   - **Phase 2 sections present:** Primary nav (`Demo`, `Capabilities`, `Examples`, `Setup`, `Privacy`, `FAQ`, `Download`), editorial hero, interactive stage (`#demo`), 4-card `#capabilities` (including `#standalone-cursor-btn`), 3-card `#examples` (Chrome, Paint, Google Sheets with `[data-try-scenario]`), `#compare` audit table, `#setup` (Windows install + `gemini-3.1-flash-lite` key setup), `#privacy`, `#faq` (`<details>` accordion), `#download` + `#status` workspace split.
   - **Phase 3 12 simulated states verified in `demo.js`:** `compact` (`.is-compact`), `idle`, `listening`, `instruction`, `working` (`.is-working`), `pointing` (`translate3d` WAAPI), target highlighting (`.is-targeted` across `chrome`, `notes`, `sheets`, `paint`), `review` (`#sim-review` + `#sim-sharing` + 20s expiry), English `#caption-strip` updates, `done` + bounded session history (`<= 10`), `stopped` (Stop button, `#review-cancel`, `#action-btn.is-running`, and `Escape`), and `error` + recovery (`#error-retry-btn`, `Stop`/`Escape`, or starting a new command).

---

## 4. UI Recommendations for Codex (`codex/windows` — Not Modified Here)

1. **Replace remaining Unicode glyphs in `SkyDesk-Rebuild/bar.html` with inline SVGs + ARIA state attributes:**
   - `codex/windows` already upgraded `#screen` to an inline `<svg>` with `aria-label="Choose a window"` (`bar.html:7`), but `#history` (`↺`), `#gear` (`⚙`), `#voice` (`▂▅▇▅▂`), and `#action` (`↑`/`■`) still use Unicode text glyphs without `aria-label`, `aria-expanded`, `aria-controls`, or `aria-pressed`. Replace them with inline SVGs matching `website/index.html` and bind `aria-expanded` on `#orb`, `#history`, `#gear`, `#screen`, and `aria-pressed` on `#voice`.
2. **Modernize `SkyDesk-Rebuild/pointer.html` motion, hotspot consistency, and reduced motion:**
   - Line 10 (`point` mode) subtracts `(3, 3)` (`(point.x-3)+'px', (point.y-3)+'px'`) while line 13 (`demo cursor` fallback) uses percentages (`15%,72%` → `45%,31%` → `73%,53%`), and both animate layout-triggering `left`/`top` without checking `prefers-reduced-motion: reduce`. Switch to GPU-composited `transform: translate3d(...)` and snap immediately when `matchMedia('(prefers-reduced-motion: reduce)').matches` is true.
3. **Harden CSP in `SkyDesk-Rebuild/bar.html` and `pointer.html`:**
   - Remove `'unsafe-inline'` from `bar.html` (`style-src 'self' 'unsafe-inline'`) and add `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'">` to `pointer.html` by moving its inline `<script>` to `pointer.js`.
4. **Fix mini-mode shadow clipping and focus-ring consistency in `SkyDesk-Rebuild/ui.css`:**
   - `body` padding is `14px` (`ui.css:2`) while `main`'s `0 4px 13px` shadow reaches `17px` downward; increase bottom/side window padding to `18px` (matching `86px`→`94px` bounds if desired) or soften blur radius to `10px` (`4 + 10 = 14px`) so the transparent window does not clip the shadow. Also consider expanding `:focus-visible` outline from `2px` (`ui.css:9`) to `3px` for stronger keyboard visibility.
5. **Align UI history limit, preserve Stop during `speechSynthesis`, and restore `Escape` focus in `SkyDesk-Rebuild/ui.js`:**
   - `#past` displays up to `20` turns (`ui.js:133`), whereas `main.cjs:155` / `agent.cjs:22` send at most `8` history entries (`4` user/model pairs) to Gemini and reset `history` on `source` change (`main.cjs:113`). Add a subtle label in `#past` clarifying `"Recent UI log (up to 20); Gemini chat context uses last 4 turns"` (or align counts).
   - Note that `codex/windows` already keeps `#action` in `■` Stop mode while `speechSynthesis` speaks (`ui.js:138–150`, resolving `8412e08`'s early reset); keep this invariant when refactoring to SVG icons and add focus restoration to the triggering button (`#screen`, `#history`, `#gear`, or `#prompt`) whenever `Escape` closes `#picker`, `#past`, `#settings`, or `#review`.

---

## 5. Merge Integration Note for `phase.test.cjs` (Owned by Codex)

`phase.test.cjs` was **not modified** on `antigravity/website` because it is owned by Codex. Currently, both snapshots assert against the pre-upgrade single-`span` mockup (`page.click('button')` and `page.innerText('span') === 'Demo cursor'` / `'Talk or type'`):
- `SkyDesk-Web/phase.test.cjs` (`8412e08` snapshot): **lines 47–55**
- `SkyDesk-Rebuild/phase.test.cjs` (`codex/windows`): **lines 72–80**

Because the upgraded `website/index.html` now includes a header brand, hero CTA, interactive command bar, 4 mock cards, and `#caption-strip`, those assertions will fail after merging `antigravity/website` unless Codex updates that block to target the new semantic IDs:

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

---

## 6. Verification & Screenshot Evidence

All screenshots and external Playwright verification suites are stored **outside** `C:\Users\mubee\Downloads\SkyDesk-Web` so the branch remains strictly scoped to `website/` and `docs/visual-audit.md`.

### A. Reference & Prior Baseline (`fcca1fb`) Captures

- **Public Skydive reference capture (`1280×900`):**
  `C:\Users\mubee\.gemini\antigravity\brain\3c17f9c2-526f-4a3e-948f-6c1f556f41bc\browser_evidence\5d0c0d94-34e9-419e-aa7b-021f286d1688\final_step_49.png`
- **SkyDesk Electron bar shell (`640×320`):**
  `C:\Users\mubee\.gemini\antigravity\brain\3c17f9c2-526f-4a3e-948f-6c1f556f41bc\scratch\skydesk-bar-app.png`
- **Earlier `fcca1fb` website verification suite (`before-*` / `after-*`):**
  `C:\Users\mubee\.gemini\antigravity\brain\3c17f9c2-526f-4a3e-948f-6c1f556f41bc\scratch\` (`before-desktop.png`, `before-mobile.png`, `after-desktop-idle.png`, `after-desktop-voice-listening.png`, `after-desktop-active.png`, `after-desktop-dark.png`, `after-mobile-360.png`, `after-mobile-360-active.png`, `after-reduced-motion.png`).

### B. Phase 4 Playwright Verification & Screenshot Evidence (Completed — 5/5 Suites Passed)

Verified via external Playwright runner (`C:\Users\mubee\.gemini\antigravity\brain\c0197e3a-8558-45c5-a4dc-2705860a51a0\scratch\tests\verify-website.cjs`, blocking `^https?:` requests):

- **Viewports & 200% zoom:** Passed at `360×760`, `768×1024`, `1280×800`, `1920×1080`, `640×400` (200% zoom equivalent), and CSS `zoom: 2` at `1280×800` (`scrollWidth <= innerWidth`, zero clipped nav/bar/toolbar controls, zero broken anchors/assets, zero console/page/CSP errors).
- **Performance & payload:** Light `DOMContentLoaded` `207ms` wall / `199ms` nav timing (`< 500ms`), Dark `218ms`; total local payload `87,745 B` (`index.html` `33,478 B`, `styles.css` `29,702 B`, `demo.js` `24,565 B`).
- **Reduced motion & timing:** `0` active animations under `prefers-reduced-motion: reduce`; step dwell times `1200ms–1600ms` (`>= 1200ms`).
- **All 9 Phase 4 screenshots in `C:\Users\mubee\.gemini\antigravity\brain\c0197e3a-8558-45c5-a4dc-2705860a51a0\scratch\screenshots\`:**
  - `mobile-360.png` (`360×760`)
  - `tablet-768.png` (`768×1024`)
  - `desktop-1280-light.png` (`1280×800`)
  - `desktop-1280-dark.png` (`1280×800`, dark)
  - `desktop-1280-active.png` (`1280×800`, active pointing)
  - `desktop-1280-review.png` (`1280×800`, action preview)
  - `desktop-1280-error.png` (`1280×800`, error + recovery)
  - `desktop-1280-reduced-motion.png` (`1280×800`, reduced motion)
  - `desktop-1920.png` (`1920×1080`)
