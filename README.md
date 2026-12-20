# SkyDesk

**SkyDesk** (`skydesk-win`) is a standalone, open-source voice-and-vision desktop assistant for **Windows x64**. Speak naturally or type a command from a floating frosted-glass bar, watch a smooth sculpted virtual pointer guide and operate real Windows apps over a **change-driven live screen feed**, and keep full control with deterministic safety confirmations, Windows DPAPI key encryption, and modular Model Context Protocol (MCP) plugins.

**[Download SkyDesk v0.1.3 for Windows x64 (.exe)](https://github.com/mohamedmubeels/SkyDesk/releases/download/v0.1.3/SkyDesk-Setup-0.1.3-x64.exe)** · [View Release Notes](https://github.com/mohamedmubeels/SkyDesk/releases/tag/v0.1.3)

> **App Identity & Custom Wake Name:** The application remains **SkyDesk**, while **Settings → General → Call / Wake Name** lets you set any call name you like (default: `SkyDesk`, so you can say `"Hi SkyDesk, ..."` or rename it to `"Nova"`, `"Jarvis"`, etc.) — or leave always-on mic off and use your own custom global shortcut.

---

## Why Choose SkyDesk?

| Capability | SkyDesk (Windows, Open Source) | Closed macOS-only Assistants | Basic Screenshot-Loop Agents |
|---|---|---|---|
| **Platform** | Native **Windows x64** `.exe` installer | Often macOS-only or closed-source | Scripts / terminal / browser-only |
| **Screen Vision Pipeline** | **Change-driven live video feed** (48×27 grayscale diff detector + instant post-action refresh) | Closed live feed | Slow fixed-interval full-screen polling |
| **Capture Cleanliness** | Capturable by Snipping Tool / `Win+Shift+S` by default; optional **Hide from Screenshots** toggle (`setContentProtection`) in Settings | OS-native | Floating UI often blocks screenshots |
| **UI Grounding Accuracy** | Dual **Windows UIAutomation + offline Tesseract WASM OCR** exact-pixel binding | Proprietary | Vision coordinates only (frequent misses) |
| **Provider Freedom** | **Gemini Live** (default), **OpenAI Realtime**, **OpenRouter**, **Ollama (local)**, **Offline** | Single vendor lock-in | Usually single hardcoded API |
| **Activation & Privacy** | **Shortcut Only** (zero background streaming, customizable hotkey) *or* opt-in **Always-On Wake** | Always-on / cloud-only | Manual CLI |
| **Safety & Secrets** | DPAPI-encrypted vault, password-field guard, destructive-command & chord blocks, human takeover pause, `Esc Esc` kill switch | Closed policy | Minimal or none |
| **License & Extensibility** | **MIT License** + modular **MCP** plugin host | Proprietary | Varies |

---

## How It Works (Architecture)

SkyDesk separates sandboxed Electron UI surfaces, native Windows automation, live multimodal AI streaming, and deterministic safety enforcement so actions stay **fast, smooth, and safe**:

```mermaid
flowchart TD
    U["User (Voice / Text / Custom Hotkey / Wake Name)"] --> B["Floating Frosted-Glass Bar (React + Vite, sandboxed)"]
    B -->|"48×27 diff check + 16 kHz AudioWorklet"| M["Electron Main Process (window-manager + IPC guards)"]
    M --> L["Live Agent Controller (live-agent.ts)"]
    L -->|"Fast WebSocket"| P["Gemini Live (default) / OpenAI Realtime"]
    L -->|"Vision + Tool Loop"| H["OpenRouter / Ollama Local / Offline"]
    L --> E["Action Executor + Safety Policy (policy.ts)"]
    E -->|"Pass"| G["Dual Grounding: .NET UIA Daemon + Offline WASM OCR"]
    E -->|"Password / Destructive / Write"| A["Human Approval Gate (Cancel auto-focused)"]
    G --> W["Win32 Koffi Driver (SendInput + minimum-jerk glide)"]
    E --> MCP["MCP Plugin Host (@modelcontextprotocol/sdk)"]
    W --> T["Hardware Takeover Guard (Mouse / Key / Esc Esc)"]
    W --> O["Click-Through Overlay (Cursor, Dual-Contrast Halo, Badges)"]
```

### Why It Feels Smooth & Responsive
1. **Change-Driven Live Video Feed (no sluggish 2.6 s polling):** While a live call is active, a tiny `48×27` grayscale diff detector ticks every `260 ms` in the renderer. The instant anything changes on screen (scrolling, typing, opening a window, clicking a button), SkyDesk pushes a crisp `1024 px` JPEG frame (`0.72` quality) within `~380 ms`; when the screen is idle, redundant uploads pause (with a `3.5 s` heartbeat) to keep bandwidth and time-to-first-token low.
2. **Instant Post-Action Refresh:** After every click, drag, type, or launch, the agent requests a **fresh frame** (`forceFresh: true`, bypassing frame cache) so follow-up steps react to what just happened instead of a stale screenshot.
3. **Snappy Voice Turn-Taking & Lightweight Context:**
   - **Gemini Live (`gemini-3.8-live`)**: pinned to `v1beta` (`httpOptions: { apiVersion: "v1beta" }`), configured with `START_SENSITIVITY_HIGH`, `END_SENSITIVITY_HIGH`, `prefixPaddingMs: 120`, and `silenceDurationMs: 360` (plus `ThinkingLevel.LOW` on extended-thinking models, sanitized MCP tool schemas, paginated `Test Key`, friendly DNS/offline errors for `ENOTFOUND`, `gemini-3.5-flash-lite` HTTP fallback, and session resumption across `goAway`).
   - **OpenAI Realtime (`gpt-realtime-2.1`)**: configured with `server_vad` (`silence_duration_ms: 280`, `prefix_padding_ms: 180`) and **rolling 2-frame `input_image` eviction** (`conversation.item.delete`) so long sessions never bloat context or slow down responses.
4. **Fluid Human-Like Pointer Motion:** `win32-driver.ts` drives `user32.dll` `SendInput` with Per-Monitor DPI awareness and a quintic **minimum-jerk** trajectory curve (`glideTo`), paired with a hardware-accelerated click-through overlay arrow whose painted tip sits at `(0, 0)` and emits dual-contrast click halos visible on both dark and pure-white apps.
5. **Instant Local Fast-Path:** Common actions (`open calculator`, `scroll down`, `show numbers`, `highlight center`, `clear`, `Esc Esc`) execute locally in milliseconds without waiting on a cloud round-trip.

*Honest latency note:* SkyDesk removes every avoidable local delay inside the app; total end-to-end voice reply time still depends on your network connection and the cloud provider's API response speed (or local GPU speed for Ollama).

---

## Download, Install & Run

### Option 1 — One-Click Windows Installer (`SkyDesk-Setup-0.1.3-x64.exe`)
1. Download **[SkyDesk-Setup-0.1.3-x64.exe](https://github.com/mohamedmubeels/SkyDesk/releases/download/v0.1.3/SkyDesk-Setup-0.1.3-x64.exe)** from the **[v0.1.3 GitHub Release](https://github.com/mohamedmubeels/SkyDesk/releases/tag/v0.1.3)** *(Windows x64 — no separate Node.js or Python installation required; native `koffi`, `.NET UIAutomation`, offline `tesseract-wasm` + English OCR model, and `@modelcontextprotocol/server-filesystem` are bundled inside `resources\app.asar.unpacked`)*.
2. Run **`SkyDesk-Setup-0.1.3-x64.exe`** (user-level per-user install, custom folder supported, optional Desktop & Start Menu shortcuts; close any older SkyDesk instance first — your DPAPI-saved keys are preserved).
3. Launch **SkyDesk** — the compact frosted-glass command bar floats near the top center of your screen and a tray icon appears in the Windows notification area.
4. Click the **Settings** gear icon (`Models` tab) to enter your API key (encrypted with Windows DPAPI) — or switch to **Ollama (Local)** / **Offline** for local use with zero cloud keys.

### Option 2 — Build & Run From Source
**Prerequisites:** Windows x64 and Node.js 20+ (verified on Node `v24.16.0`).

```powershell
git clone https://github.com/mohamedmubeels/SkyDesk.git
cd SkyDesk
npm install
npm run typecheck
npm run build
npm test
npm start
```

To package your own standalone Windows Setup `.exe` installer:

```powershell
npm run dist:win
```

---

## How to Use SkyDesk

### Tabbed Settings Drawer (`General` · `Models` · `Plugins` · `History`)
Click the **gear icon** on the command bar to open the frosted-glass drawer:

- **`General` Tab**
  - **Call / Wake Name:** Set any call name (default: `SkyDesk`). Sanitized against prompt injection and control characters while keeping the app identity as SkyDesk.
  - **Voice Activation:**
    - **Shortcut Only *(default, private)*:** Microphone stays completely off until you click the mic or press your global shortcut — zero background audio streaming.
    - **Always-On Wake:** Press mic once to arm standby and say `"Hi <your name>, ..."` hands-free. *(Transparency note: wake mode uses cloud transcript gating on Gemini Live / OpenAI Realtime, so room audio streams to your chosen provider while standby is armed. It does not run a local offline wake-word model.)*
  - **Global Toggle Shortcut:** Displayed as beveled keycaps (default **`Ctrl` + `Space`**). Click **Record** to bind any modifier combo (e.g., `Ctrl+Alt+S`) or `F1`–`F24`, or click reset to restore `Ctrl+Space`. Bare printable keys and `Escape` (reserved for emergency stop) are rejected safely, and conflicting shortcuts preserve your previous binding.
  - **Teach Mode, Voice Responses, Hide from Screenshots & Window/Power Controls:** Toggle visual callouts/halos, 24 kHz spoken audio replies, and opt-in capture protection (`Hide from Screenshots` defaults **off** so Windows Snipping Tool / `Win+Shift+S` can capture SkyDesk). Use **Window & Power** to **Reset Position**, **Hide to Tray**, or **Quit** cleanly — or click the **Power** icon on the command bar when idle. Drag from the orb icon, empty command row, or drawer header anytime (position is saved across restarts), and **double-click the orb** to collapse/expand a movable **54×54 floating mini icon**.
- **`Models` Tab**
  - Switch anytime between **Gemini Live** (`gemini-3.8-live` default, `gemini-3.8-live-extended-thinking`), **OpenAI Realtime** (`gpt-realtime-2.1`), **OpenRouter Live**, **Ollama (Local)** (custom loopback/HTTPS URL + vision model), and **Offline**.
  - **DPAPI API Key Vault & Test Key:** Save keys for Gemini, OpenAI, or OpenRouter encrypted locally via Windows DPAPI (`safeStorage`), and click **Test Key** to verify validity and live model access immediately. Error banners also include a one-click **Copy** button. Switching providers clears any unsaved key input to prevent accidentally saving a key under the wrong slot.
- **`Plugins` Tab**
  - Toggle built-in native modules (`win32-input`, `win32-uia`, `local-ocr`, `win-apps-launcher`) and the bundled stdio **`mcp-filesystem`** plugin. Write/destructive MCP tools require explicit user confirmation.
- **`History` Tab**
  - Review timestamped user prompts and assistant replies (with **Copy**, **Copy All**, and **Clear**), plus quick starter chips when empty. All entries are **secret-scrubbed before slicing/storage** and kept strictly separate from the security policy's internal action log.

### Local Commands (Instant / Works Offline)
Type or speak these anytime (even with no API key configured):
- `open calculator` · `open notepad` · `open chrome` · `open settings`
- `show numbers` (overlays numbered UIA badges on clickable controls) → then type `1`, `2`, etc.
- `find <label>` · `highlight <label|center>` · `click <x, y>`
- `scroll down` · `scroll up` · `type <text>` · `press <keys>`
- `demo cursor` · `clear` · `help`

### Emergency Controls
- **Touch your mouse or press a key** during automation → instantly pauses (`Paused · …`).
- **Press `Esc Esc` rapidly** (while active) or click **Stop** → immediately aborts audio, streaming turns, Win32 input, and overlays.

---

## Security & Privacy Summary

- **DPAPI-Only Secret Storage:** API keys are encrypted via Windows DPAPI (`electron/core/key-vault.ts`). If DPAPI is unavailable or `skydesk-secrets.json` is corrupted/unreadable, SkyDesk refuses to overwrite existing keys or fall back to plaintext.
- **Hardened Deterministic Policy (`electron/core/policy.ts`):**
  - Blocks/prompts destructive shell commands (including obfuscation, aliases, LOLBins, split-typing, **and single-keystroke typing**).
  - Blocks/prompts dangerous shortcuts via **subset matching** (catches superset chords like `alt+shift+f4` and `ctrl+shift+w`).
  - Protects password/credential fields via UIAutomation `IsPassword` checks regardless of UI plugin toggles.
  - Redacts Google, OpenAI, OpenRouter, Slack, AWS, GitHub, GitLab, HuggingFace, Stripe, JWT, `Bearer`/`Basic`, query secrets, and env/JSON credentials **before slicing** logs, UI replies, approval summaries, or history.
- **Sandboxed Electron Architecture:** Strict `contextIsolation: true`, `sandbox: true`, per-window gated `preload.ts` bridges (`skydeskBar` / `skydeskOverlay`), tight CSP (`script-src 'self'`), and main-frame sender verification on every IPC channel.
- **Non-Destructive Startup:** Temporary global-shortcut conflicts at launch warn the user without overwriting saved shortcut preferences on disk.

---

## Project Structure

- `electron/core/` — `win32-driver.ts` (`koffi` `SendInput` + minimum-jerk glide), `win32-uia.ts` (persistent DPI-aware v2 `.NET UIAutomationClient` daemon), `input-guard.ts` (human takeover detection), `ocr.ts` (offline `tesseract-wasm` + English model), `policy.ts` (deterministic risk gates + `scrubSecrets`), `key-vault.ts` (DPAPI vault, settings, hotkey/name validation, scrubbed history), `mcp-host.ts` (`@modelcontextprotocol/sdk` host), `action-executor.ts` (action dispatch & safety orchestration), `live-agent.ts` (Gemini Live `v1beta` / OpenAI Realtime / OpenRouter / Ollama / Offline + `matchWakePhrase` + error formatting), `windows-apps.ts` (allowlisted launcher).
- `electron/windows/` & `electron/main.ts` — `WindowManager` (`setContentProtection`, multi-monitor display matching, safe hotkey swapping, tray menu, overlay queue), `preload.ts`, `main.ts` (IPC mutex, local commands, lifecycle cleanup).
- `src/bar/` & `src/overlay/` — Light Frosted Liquid Glass tabbed command bar (`BarApp.tsx`, `bar.css`, `wave.ts`, `lucide-react` icons, 48×27 live-feed diff detector) and click-through sculpted cursor/halo overlay (`OverlayApp.tsx`, `overlay.css`).
- `plugins/registry.json` — Declarative native & MCP plugin manifest.
- `docs/AUDIT_REPORT.md` — 9-perspective A-to-Z engineering audit report.
- `scripts/capture-ui-previews.mjs` — Headless Electron UI preview generator (`npm run screenshots:ui`).
- `test/` — `73` automated tests (`npm test`), including 6 organized tracks under `test/tracks/` (`test:dsa`, `test:arch`, `test:security`, `test:smooth`, `test:optimizer`, `test:e2e`).

---

## Verification & Roadmap Status

- **Phase 1 — Windows Native Driver & Safety Policy:** Complete & audited.
- **Phase 2 — Floating Light Frosted Liquid Glass Bar & Click-Through Overlay:** Complete & screenshot-verified (with smooth drag, saved position, double-click mini orb icon, and Power / Turn Off popover).
- **Phase 3 — Live Voice & Vision AI Streaming (Gemini Live `v1beta`, OpenAI Realtime, OpenRouter, Ollama):** Complete, migrated to `gemini-3.5-flash-lite` fallbacks, & latency-tuned.
- **Phase 4 — Windows Packaging & A-to-Z Hardening:** Complete (`73/73` unit, track & integration tests passing, `0` TypeScript errors, standalone `SkyDesk-Setup-0.1.3-x64.exe` packaging).

---

## License & Third-Party Attribution

Licensed under the **[MIT License](LICENSE)** — free to use, modify, and distribute under the license terms.

See **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)** for open-source reference acknowledgments (`saadkamal/opensky` and `BOT-HARI-01/opendive`).
