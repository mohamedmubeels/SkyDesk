# SkyDesk

**SkyDesk** is a Windows x64 desktop assistant. Use the floating bar to type a command or start a voice session. It can point out controls, label the screen, run local commands, and perform actions after any required approvals.

Current published release **0.1.9** — **[Download SkyDesk v0.1.9 for Windows x64 (.exe)](https://github.com/mohamedmubeels/SkyDesk/releases/download/v0.1.9/SkyDesk-Setup-0.1.9-x64.exe)** · [All Releases](https://github.com/mohamedmubeels/SkyDesk/releases). See the [integration and verification notes](docs/PERFORMANCE_UX_AUDIT.md) for what changed and what needs a live account.

[Windows guide](https://mohamedmubeels.github.io/SkyDesk/) · [Development test report](website/SkyDesk-report.pdf)

## Using the bar

- Hover over the bar for settings, history and power controls. Drag the orb or header to move it. SkyDesk remembers its position. Double-click the orb to minimize the bar. Click the mini icon once to expand it. Type `demo cursor` for a local preview.
- While a voice session is active, move away from the bar to see the compact listening view. Hover to type, or use the square Stop button to end the session.
- While a task runs, a moving line indicates activity. Type a new instruction to redirect it. An approval pauses the task until you choose an action. Cancelling ends the pending task.
- Use **Settings → General → Window & Power** to reset the position, hide to the tray or quit. The tray menu can bring the bar back.
- Select **Deliberate**, **Balanced** or **Fast** under **Action speed**. Custom instructions are stored locally and sent to your chosen model. Keep secrets out of instructions.

---

## How It Works (Architecture)

SkyDesk separates sandboxed Electron UI surfaces, native Windows automation, live multimodal AI streaming, and deterministic safety enforcement so actions stay **fast, smooth, and safe**:

```mermaid
flowchart TD
    U["User (Voice / Text / Custom Hotkey / Wake Name)"] --> B["Floating Frosted-Glass Bar (React + Vite, sandboxed)"]
    B -->|"48×27 diff check + 16 kHz AudioWorklet"| M["Electron Main Process (window-manager + IPC guards)"]
    M --> L["Live Agent Controller (live-agent.ts)"]
    L -->|"Fast WebSocket"| P["Gemini Live (default) / OpenAI Realtime"]
    L -->|"Vision and tools"| H["OpenRouter / Ollama"]
    M -->|"Local commands"| E
    L --> E["Action Executor + Safety Policy (policy.ts)"]
    E -->|"Pass"| G["Dual Grounding: .NET UIA Daemon + Offline WASM OCR"]
    E -->|"Password / Destructive / Write"| A["Human Approval Gate (Cancel auto-focused)"]
    G --> W["Win32 Koffi Driver (SendInput + minimum-jerk glide)"]
    E --> MCP["MCP Plugin Host (@modelcontextprotocol/sdk)"]
    W --> T["Hardware Takeover Guard (Mouse / Key / Esc Esc)"]
    W --> O["Click-Through Overlay (Cursor, Dual-Contrast Halo, Badges)"]
```

### Responsiveness

- A 48 × 27 grayscale comparison skips JPEG encoding for small changes during a live session. Periodic refreshes keep context current.
- Typed vision tasks request a fresh frame after tool calls. Each follow-up request retains the instructions and tool results along with the most recent available frame.
- Local commands run without waiting for model credentials or file plugin startup. Native input uses time-based pointer motion and checks focus while typing. End-to-end latency depends on the computer, network and provider.

---

## Download, Install & Run

To request Chrome specifically, type “Open Gemini in Chrome” or “Open YouTube in Chrome” and approve the displayed URL. Without “in Chrome”, Windows uses your default browser.

For a spreadsheet, try `Open Google Sheets in Chrome`. To capture a problem, right-click the SkyDesk tray icon, select **Copy screen in 3 seconds**, then paste with Ctrl+V. This copies the full display to the clipboard. Review it for private content before sharing. The command is disabled when capture protection is on.

### Windows installer

1. Download **[SkyDesk-Setup-0.1.9-x64.exe](https://github.com/mohamedmubeels/SkyDesk/releases/download/v0.1.9/SkyDesk-Setup-0.1.9-x64.exe)** from [v0.1.9](https://github.com/mohamedmubeels/SkyDesk/releases/tag/v0.1.9), or build this branch to produce `release\SkyDesk-Setup-0.1.9-x64.exe`.
2. Quit any running SkyDesk instance from its tray menu. Run the installer, which installs for your Windows account automatically.
3. On first launch, choose Gemini, OpenAI or OpenRouter and save your own API key. Select **Test Key** to check access. Gemini and OpenAI support live voice. Provider charges apply to your account.
4. To use SkyDesk without a cloud key, choose **Offline** for local commands or **Ollama** for a local model. You can change providers later in **Settings → Models**. Try `help`, `highlight center` and `clear`.

### Build and test from source

Use Windows x64 and a recent Node.js release. This build was tested on Node 24.

```powershell
git clone --branch codex/skydesk-performance-ux https://github.com/mohamedmubeels/SkyDesk.git
Set-Location SkyDesk
npm ci
npm run typecheck
npm run build
npm test
npm run test:app
npm start
```

After quitting the app, build the Windows installer and test the distributed files.

```powershell
npm run dist:win
npm run test:app -- --packaged
```

---

## How to Use SkyDesk

### Tabbed Settings Drawer (`General` · `Models` · `Plugins` · `History`)
Select the gear on the command bar to open settings.

- **`General` Tab**
  - You can change the wake name while the application keeps its SkyDesk identity.
  - **Voice Activation:**
    - **Shortcut Only *(default, private)*:** Microphone stays completely off until you click the mic or press your global shortcut — zero background audio streaming.
    - **Always-On Wake:** Press mic once to arm standby and say `"Hi <your name>, ..."` hands-free. *(Transparency note: wake mode uses cloud transcript gating on Gemini Live / OpenAI Realtime, so room audio streams to your chosen provider while standby is armed. It does not run a local offline wake-word model.)*
  - **Global Toggle Shortcut:** Displayed as beveled keycaps (default **`Ctrl` + `Space`**). Click **Record** to bind any modifier combo (e.g., `Ctrl+Alt+S`) or `F1`–`F24`, or click reset to restore `Ctrl+Space`. Bare printable keys and `Escape` (reserved for emergency stop) are rejected safely, and conflicting shortcuts preserve your previous binding.
  - **Teach Mode, Voice Responses & Hide from Screenshots:** Toggle visual callouts/halos, 24 kHz spoken audio replies, and opt-in capture protection (`Hide from Screenshots` defaults **off** so Windows Snipping Tool / `Win+Shift+S` can capture SkyDesk).
- **Models**
  - **Usage & credit** shows the latest token count a provider reported. OpenRouter can report account credit or a capped key's remaining allowance on refresh. Use **Open billing** for Gemini and OpenAI or when the provider cannot return a balance.
  - Switch anytime between **Gemini Live** (`gemini-3.8-live` default, `gemini-3.8-live-extended-thinking`), **OpenAI Realtime** (`gpt-realtime-2.1`), **OpenRouter Live**, **Ollama (Local)** (custom loopback/HTTPS URL + vision model), and **Offline**.
  - **DPAPI API Key Vault & Test Key:** Save keys for Gemini, OpenAI, or OpenRouter encrypted locally via Windows DPAPI (`safeStorage`), and click **Test Key** to verify validity and live model access immediately. Error banners also include a one-click **Copy** button. Switching providers clears any unsaved key input to prevent accidentally saving a key under the wrong slot.
- **`Plugins` Tab**
  - Toggle built-in native modules (`win32-input`, `win32-uia`, `local-ocr`, `win-apps-launcher`) and the bundled stdio **`mcp-filesystem`** plugin. Write/destructive MCP tools require explicit user confirmation.
- **`History` Tab**
  - Review timestamped user prompts and assistant replies (with **Copy**, **Copy All**, and **Clear**), plus quick starter chips when empty. All entries are **secret-scrubbed before slicing/storage** and kept strictly separate from the security policy's internal action log.

### Offline commands

Type these commands without an API key. Spoken commands require a live voice provider.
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
- `test/` contains unit, integration, policy and performance tests. The six tracks can also run separately using the package scripts.
- `scripts/smoke-app.cjs` runs a real Electron session with a temporary profile, a synthetic image and a loopback provider. Use `--packaged` after building the installer to exercise the app archive.
- [Integration audit](docs/PERFORMANCE_UX_AUDIT.md) describes the current checks and their limits.

---

## License & Third-Party Attribution

Licensed under the **[MIT License](LICENSE)** — free to use, modify, and distribute under the license terms.

See **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)** for open-source reference acknowledgments (`saadkamal/opensky` and `BOT-HARI-01/opendive`).
