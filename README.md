# SkyDesk

**SkyDesk** (`skydesk-win`) is a standalone, voice-and-vision desktop assistant for **Windows x64** featuring a floating dark-glass command bar, a click-through transparent virtual cursor and Teach-Mode vector overlay, native Win32 automation with human takeover detection, offline UI grounding, deterministic safety confirmation gates, and a modular Model Context Protocol (MCP) plugin host.

---

## Architecture Overview

SkyDesk separates native Windows control, sandboxed Electron UI surfaces, and safety policy enforcement:

```
Voice / Text Input (Bar Window: dark-glass UI + AudioWorklet + Canvas waveform)
        │
        ▼
Deterministic Safety Policy (electron/core/policy.ts)
  ├── Credential guard (protects password inputs via UIA IsPassword)
  ├── Destructive shell & dangerous chord blocklist + split-typing guard
  └── Human-in-the-loop approval drawer (Cancel auto-focused modal alertdialog)
        │
        ▼
Dual UI Grounding & Windows Control (electron/core/*)
  ├── Win32 Koffi Driver (user32.dll SendInput + minimum-jerk cursor glide)
  ├── Physical mouse/keyboard human-takeover guard (input-guard.ts)
  ├── Persistent Per-Monitor DPI-Aware v2 .NET UIAutomationClient daemon
  ├── Offline Tesseract WASM OCR (tesseract-wasm + @tesseract.js-data/eng)
  ├── MCP Host (@modelcontextprotocol/sdk + server-filesystem)
  └── Windows DPAPI-encrypted secret vault (key-vault.ts)
        │
        ▼
Full-Screen Click-Through Overlay (Overlay Window: AI cursor, ripples, badges, boxes)
```

---

## Project Structure

- `electron/core/`
  - `win32-driver.ts` — Native `koffi` bindings for `user32.dll` `SendInput`, smooth `minimumJerk` pointer trajectory, virtual-desktop bounds, and keyboard/scroll input.
  - `win32-uia.ts` — Persistent Per-Monitor DPI-Aware v2 `.NET UIAutomationClient` PowerShell daemon (`snapshotActiveWindow`, `probeControlAtPoint`).
  - `input-guard.ts` — Detects physical user clicks, key presses, and pointer drift to pause automation immediately on human takeover.
  - `ocr.ts` — Offline `tesseract-wasm` + English model OCR locator with bright-text dark-UI isolation and automatic idle unloading.
  - `policy.ts` — Deterministic pre-execution risk checks (`assessActionRisk`), zero-width character normalization, credential guard, and secret redaction.
  - `key-vault.ts` — Settings persistence and Windows DPAPI secret encryption (`safeStorage`) with no plaintext secret fallback.
  - `mcp-host.ts` — `@modelcontextprotocol/sdk` stdio client host with fail-closed tool approval policies and packaged `app.asar.unpacked` resolution.
  - `windows-apps.ts` — Allowlisted Windows app and URI launcher (`calculator`, `notepad`, `settings`, etc.).
- `electron/windows/` & `electron/main.ts`
  - `window-manager.ts` — Manages the frameless floating glass bar, full-screen click-through transparent overlay, global hotkey registration, double-`Esc` emergency abort, DPI/display bounds syncing, and system tray controls.
  - `preload.ts` — Context-isolated, sandbox-compatible IPC bridge (`skydeskBar`, `skydeskOverlay`).
  - `main.ts` — Action executor, UIA/OCR target resolution, offline local command dispatcher, IPC validation, and lifecycle cleanup.
- `src/bar/` & `src/overlay/`
  - `BarApp.tsx`, `wave.ts`, `bar.css` — Floating dark-glass bar, 16 kHz `AudioWorklet` capture + mountain-ridge canvas waveform, accessible `alertdialog` confirmation gate, and Settings & Plugins drawer.
  - `OverlayApp.tsx`, `overlay.css` — Hardware-accelerated virtual cursor, click halo ripples, numbered UI badges, and Teach-Mode callouts (`prefers-reduced-motion` aware).
- `plugins/registry.json` — Declarative plugin manifest for native Windows capabilities and MCP stdio servers.

---

## Development Setup

### Prerequisites
- Windows x64
- Node.js 20+ (verified on Node `v24.16.0`)

### Commands

```bash
npm install
npm run typecheck
npm run build
npm test
npm start
```

To build the standalone Windows NSIS installer (`SkyDesk-Setup-<version>-x64.exe` into `release/`):

```bash
npm run dist:win
```

---

## Build Roadmap Status

- **Phase 1 — Windows Native Driver & Safety Policy**: Complete & multi-agent audited (Win32 `SendInput` via `koffi`, `.NET UIAutomation` daemon with unfocused cross-window `ProbePoint` & focused password checks, offline `tesseract-wasm` OCR, DPAPI secret vault, deterministic safety policy, MCP filesystem host).
- **Phase 2 — Floating Dark-Glass Bar & Click-Through Overlay**: Complete & verified in headless Electron (`WindowManager`, sandboxed per-window `preload`, React dark-glass bar + `AudioWorklet` capture, modal `alertdialog` confirmation gate, click-through cursor & Teach-Mode overlay).
- **Phase 3 — Live Voice & Vision AI Streaming**: Complete (`electron/core/live-agent.ts` supporting **Gemini Live (`gemini-3.8-live`)** default, **OpenAI Realtime (`gpt-realtime-2.1`)**, **OpenRouter Live**, and **Ollama Local** vision/tool loops with dynamic `@modelcontextprotocol/server-filesystem` tools, safety approval gates, and `Esc Esc` / barge-in interruption handling; `29/29` automated unit/integration tests green).
- **Phase 4 — End-to-End Packaging**: Complete (`electron-builder` NSIS packaging compiled standalone **`SkyDesk-Setup-0.1.0-x64.exe`** & `win-unpacked\SkyDesk.exe` with unpacked native/MCP/WASM runtime dependencies).

---

## License & Attribution

Licensed under the [MIT License](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for open-source reference acknowledgments (`saadkamal/opensky` and `BOT-HARI-01/opendive`).
