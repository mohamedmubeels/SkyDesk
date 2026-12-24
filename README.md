<div align="center">

<img src="orb.svg" alt="SkyDesk icon" width="84" height="84" />

# SkyDesk for Windows

**A lightweight, always-on-top floating voice & screen assistant for Windows 10/11 — talk or type, inspect a chosen window, preview every action, and stop instantly.**

<p>
  <a href="https://github.com/mohamedmubeels/SkyDesk/releases/download/v0.0.4-dev/SkyDesk-Preview-Setup-0.0.4-x64.exe">
    <img src="https://img.shields.io/badge/Download-Windows%20x64%20(v0.0.4--dev)-1d4ed8?style=for-the-badge&logo=windows&logoColor=white" alt="Download Windows x64 installer" />
  </a>
  <a href="https://mohamedmubeels.github.io/SkyDesk/">
    <img src="https://img.shields.io/badge/Live%20Website-Interactive%20Demo-12151f?style=for-the-badge&logo=githubpages&logoColor=white" alt="Live Website" />
  </a>
  <a href="https://github.com/mohamedmubeels/SkyDesk/releases/tag/v0.0.4-dev">
    <img src="https://img.shields.io/badge/Release-Pre--release%20(Unsigned)-b45309?style=for-the-badge" alt="Pre-release Unsigned" />
  </a>
</p>

<p>
  <img src="https://img.shields.io/badge/Electron-45.8.2-47848F?logo=electron&logoColor=white" alt="Electron 45.8.2" />
  <img src="https://img.shields.io/badge/Node.js-24%2B-339933?logo=nodedotjs&logoColor=white" alt="Node.js 24+" />
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D4?logo=windows&logoColor=white" alt="Windows 10/11 x64" />
  <img src="https://img.shields.io/badge/Tests-26%2F26%20Passing-15803d" alt="26/26 Passing" />
</p>

[One-Click Download](#-one-click-download--install) · [Live Demo](https://mohamedmubeels.github.io/SkyDesk/) · [Features](#-features--status) · [Shortcuts & Commands](#-usage-shortcuts--commands) · [Privacy & Security](#-privacy--security) · [Run from Source](#-run-from-source--verify)

</div>

---

## ⚡ One-Click Download & Install

Click the button below to download the Windows x64 NSIS installer directly, then **double-click `SkyDesk-Preview-Setup-0.0.4-x64.exe`** to install (one-click per-user setup; no administrator rights required, creates a desktop shortcut).

| Item | Details |
| :--- | :--- |
| **Direct Installer (One-Click)** | **[Download `SkyDesk-Preview-Setup-0.0.4-x64.exe`](https://github.com/mohamedmubeels/SkyDesk/releases/download/v0.0.4-dev/SkyDesk-Preview-Setup-0.0.4-x64.exe)** |
| **Release Page** | [github.com/mohamedmubeels/SkyDesk/releases/tag/v0.0.4-dev](https://github.com/mohamedmubeels/SkyDesk/releases/tag/v0.0.4-dev) |
| **Live Interactive Website** | [mohamedmubeels.github.io/SkyDesk](https://mohamedmubeels.github.io/SkyDesk/) *(offline browser simulation — never touches your mic, screen, or desktop)* |
| **Version / Channel** | `v0.0.4-dev` · Pre-release (`Electron 45.8.2`) |
| **File Size** | `122,135,095` bytes (`~116.5 MiB`) |
| **Signing Status** | **Unsigned** (`NotSigned` — Windows SmartScreen will prompt until code-signed) |
| **Installer SHA-256** | `c41886af4a5e486f59696b88a235cb90e1810e62aae3c2e904d28e6f2f1d2b6f` ([`SHA256SUMS.txt`](https://github.com/mohamedmubeels/SkyDesk/releases/download/v0.0.4-dev/SHA256SUMS.txt)) |

> [!WARNING]
> **Unsigned Developer Preview:** This build does not yet have a Windows Code Signing certificate. When you double-click the installer, Windows Defender SmartScreen may display *"Windows protected your PC"*. Only proceed after verifying the SHA-256 checksum matches `c41886af4a5e486f59696b88a235cb90e1810e62aae3c2e904d28e6f2f1d2b6f`.

**Verify the download in PowerShell:**

```powershell
Get-FileHash "$env:USERPROFILE\Downloads\SkyDesk-Preview-Setup-0.0.4-x64.exe" -Algorithm SHA256
```

**Requirements:** Windows 10 or Windows 11 (x64), microphone (optional, for voice), and your own **Google Gemini API key** (no key is bundled inside SkyDesk).

---

## ✨ What Is SkyDesk?

SkyDesk is an independent, clean-room Windows floating assistant inspired by the interaction goals of [OpenAI’s Meet Skydive](https://openai.com/index/meet-skydive/). It runs as a minimal translucent pill at the top of your display with:

- **Compact & expanded floating bar** that stays on top without cluttering your screen.
- **Continuous duplex voice** (Gemini Live API, `gemini-3.8-live`) with 16 kHz PCM16 capture, 24 kHz playback, instant barge-in interruption, and live transcripts.
- **Turn-based & reviewed screen fallback** (`gemini-3.1-flash-lite`) for opt-in single-window inspection and typed Q&A.
- **Separate click-through black pointer** (`pointer.html`) that glides to targets and previews straight drag paths while leaving your physical mouse free.
- **Reviewed desktop control** (`control.cjs` via Koffi/Win32 `SendInput`) that waits for an explicit **Apply once** confirmation within 20 seconds and aborts instantly if focus changes, pixels move, or you touch your mouse.
- **Instant Stop everywhere** via `Ctrl+Shift+Space`, `Esc`, or the bar’s `■` button.

> This is an independent developer preview (`v0.0.4-dev`). It does **not** claim exact visual or performance parity with OpenAI Skydive.

---

## 📊 Features & Status

| Feature | Status | Details |
| :--- | :---: | :--- |
| Floating always-on-top bar + compact orb | Verified locally | Transparent frameless Electron `45.8.2` bar with single-instance lock, crash recovery & monitor switching |
| Separate click-through black pointer | Verified locally | GPU `transform: translate3d` motion, `(3, 3)` hotspot, dashed drag preview, reduced-motion snap |
| Allowlisted app commands | Verified locally | `demo cursor`, `open Chrome`, `open Paint` (with Win11 `WindowsApps` fallback), `open Google Sheets` |
| Continuous duplex voice (`gemini-3.8-live`) | Implemented · unit/loopback tested | `live.cjs` + `audio-worklet.js` (`ScriptProcessorNode` fallback), barge-in, grounding links, allowlisted tool calls |
| Turn-based voice & TTS fallback (`gemini-3.1-flash-lite`) | Verified locally (mocked) | Up to 20s WAV recording, optional pause-to-send, stereo downmix, markdown-stripped `speechSynthesis` with active `■` Stop |
| Opt-in single-window capture & review | Verified locally (disposable Chrome/Paint) | Excludes SkyDesk windows, checks geometry/pixel diff, 20s expiring `Apply once` review, drag release guarantee |
| Grounded web search | Verified locally (mocked) | Separated `google_search` tool calls; returns only verified `https://` source links |
| Responsive website & 12-state simulation | Live | [mohamedmubeels.github.io/SkyDesk](https://mohamedmubeels.github.io/SkyDesk/) — tested `360px`–`1920px`, dark/light/forced-colors, reduced motion, 0 console errors |
| Live Gemini API responses | Pending user key | `npm run verify:live` reports `BLOCKED/UNVERIFIED` until `GEMINI_API_KEY` is provided in your environment |
| Windows Code Signing | Pending cert | `npm run verify:signing` reports `NotSigned`; installer is unsigned until `CSC_LINK` / store cert is configured |

---

## 🧠 Architecture & Voice Routing

```mermaid
flowchart LR
    U["User (Voice or Text)"] --> B["Floating Bar (bar.html + ui.js)"]
    B -->|"Cursor demo (no screen)"| L["pointer.html (Click-Through Overlay)"]
    B -->|"Duplex ON"| LV["live.cjs (Gemini Live · gemini-3.8-live)"]
    B -->|"Duplex OFF or typed"| AG["agent.cjs (gemini-3.1-flash-lite)"]
    LV -->|"16 kHz PCM16 in / 24 kHz out"| U
    LV -->|"Visual cursor & key tools"| SC["screen.cjs (Screen / Window Capture)"]
    AG -->|"google_search"| W["HTTPS Sources Only"]
    AG -->|"JSON action plan"| SC
    SC -->|"Synchronized arrow & ripple"| P["pointer.html (Topmost Click-Through Overlay)"]
    SC -->|"Apply once (default) or Auto-run"| CT["control.cjs (Smooth Bezier SendInput)"]
```

### Dual Voice Modes

- **Continuous Duplex Voice + Live Screen (`live.cjs` + `audio-worklet.js` · `gemini-3.8-live`):** Active by default (`#duplex` checked). Uses `contextWindowCompression: { slidingWindow: {} }` for longer live sessions. When you choose **Entire screen** or a single window (or enable **`Share entire screen automatically with live voice`** in Settings), SkyDesk streams changed JPEG frames (`~1 fps`, `realtimeInput.video`) alongside 16 kHz mono PCM16 audio into Gemini Live, plays back 24 kHz PCM16 audio with instant barge-in clearing on `interrupted`, and drives Windows **visually cursor-first like a human** with no command-launcher hijacking (`run_desktop_command` and `CMD:` redirects removed): `click_on_screen`, `double_click_on_screen`, `right_click_on_screen`, `scroll_on_screen`, `drag_on_screen`, `type_on_screen`, `type_text`, and safe `press_key` shortcuts (`Win`, `Win+Down`, `Win+D`, `Alt+Tab`, `Enter`, `Tab`, `Ctrl+L/T/W/C/V/A/F`, etc. — `Win+R` and `Alt+F4` blocked). The real OS cursor glides along a smooth quadratic Bezier curve with synchronized click ripples and **stays at the clicked location** (no snap-back). **Apply once** / **Cancel** confirmation is **on by default**; toggle **`Auto-run clicks & typing (hands-free mode)`** in Settings (`⚙`, editable mid-session!) to run consecutive steps continuously (emergency stop, `> 4 px` mouse takeover abort, and no unrestricted `cmd`/`powershell`/script execution stay enforced). Also includes `search_user_files`, `open_user_file` (PDFs/docs/images/media/HTML in Chrome or default app), `open_url` (`https://` only), and `point_on_screen`.
- **Turn-Based & Reviewed Screen Mode (`agent.cjs` · `gemini-3.1-flash-lite`):** Used when `#duplex` is unchecked or for standalone typed questions (WAV audio up to 20s, optional RMS pause-to-send, `speechSynthesis` reply with active `■` Stop button, and single-snapshot JSON action previews).

---

## ⚙️ Technical Deep-Dive: How It Works Under the Hood

### 1. Process Isolation & IPC Contract (`bridge.cjs` ↔ `main.cjs`)

SkyDesk runs **three isolated contexts** under Electron `45.8.2` (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, blocked popups/navigation/redirects, audio-only `media` permission check restricted to `bar.html`):

- **Main process (`main.cjs`):** Holds the Gemini API key in RAM, owns the global shortcuts, single-instance lock, detached app launchers, `desktopCapturer`, `koffi` Win32 calls, and the Gemini Live WebSocket.
- **Bar renderer (`bar.html`, `ui.js`, `ui.css`):** Renders the sleek translucent pill (`490 px` expanded, `82×82 px` compact orb), smooth drag-to-move from the orb or pill bar (`drag-start` / `drag-move` / `drag-end` with deferred pointer capture), double-click bar padding or single-click orb resize, microphone capture (`AudioWorklet` / `MediaRecorder`), 24 kHz playback queue, session log, and Settings. Never sees the raw API key.
- **Pointer overlay (`pointer.html`, `pointer.js`, `pointer.css`):** `focusable: false`, `skipTaskbar: true`, `setIgnoreMouseEvents(true)`, `alwaysOnTop('screen-saver')` click-through window rendering GPU-composited `transform: translate3d(...)` arrow glides with `(3, 3)` hotspot alignment and dashed drag-preview lines.

| IPC Channel | Direction | Pattern | Purpose & Validation |
| :--- | :---: | :---: | :--- |
| `ask` | Renderer → Main | `invoke` | Routes text/WAV/window-inspection requests; validates object payload, `MAX_TEXT` (`4,000`), `MAX_AUDIO_BASE64` (`2,500,000`), and `e.sender === bar.webContents` |
| `windows` / `approve` | Renderer → Main | `invoke` | Enumerates non-SkyDesk windows (`desktopCapturer`) / executes the single expiring reviewed action |
| `live-start` / `live-stop` | Renderer → Main | `invoke` / `send` | Starts or tears down a `gemini-3.8-live` WebSocket session with generation counter (`liveGen`) to drop stale frames |
| `live-audio` / `live-audio-end` / `live-text` | Renderer → Main | `send` | Streams base64 16 kHz PCM16 chunks (`<= 262,144` chars), signals `audioStreamEnd`, or sends mid-session text steering |
| `size` / `drag-*` / `monitor` / `key` / `stop` / `quit` | Renderer → Main | `send` | Resizes bar within work area, drags smoothly across displays (`clampBounds`), cycles displays, updates in-memory key (`keySource`: `env` / `session` / `none`), aborts all active work, or exits |
| `expand` / `stop` / `move` / `shortcuts` / `key-status` / `live-event` | Main → Renderer | `on` (with unsubscribe) | Pushes lifecycle events, shortcut availability, key-source badge state, pointer coordinates, and Live transcripts/audio |

Crash recovery listens on `render-process-gone` for both windows (reloads once per 10s window, resets bar size, aborts requests, and clears pending previews; quits if crash-looping within 10s). Global shortcuts unregister on `will-quit`.

---

### 2. Continuous Duplex Voice Sequence (`live.cjs` + `audio-worklet.js`)

```mermaid
sequenceDiagram
    participant Mic as Microphone (AudioWorklet)
    participant UI as bar.html / ui.js
    participant Main as main.cjs + live.cjs
    participant API as Gemini Live (gemini-3.8-live)

    UI->>Main: invoke('live-start', { search })
    Main->>API: WebSocket connect (BidiGenerateContent)
    API-->>Main: open
    Main->>API: { setup: { model, AUDIO, transcription, tools } }
    Note over Main,API: Outbound audio/text blocked until setupComplete (15s timeout)
    API-->>Main: { setupComplete }
    Main-->>UI: live-event { type: 'ready' }
    loop Every 100 ms (1,600 samples @ 16 kHz)
        Mic->>UI: Int16Array ArrayBuffer (linearly resampled)
        UI->>Main: send('live-audio', base64)
        Main->>API: { realtimeInput: { audio: pcm;rate=16000 } }
    end
    API-->>Main: serverContent (24 kHz PCM16, transcripts, groundingMetadata)
    Main-->>UI: live-event (ordered via serialized msgChain)
    Note over UI: Clears playback queue instantly on interrupted=true (barge-in)
    API-->>Main: toolCall (visual cursor / key / file tools)
    Main->>Main: Validate via parsePlan() & safe key allowlist
    Main->>API: toolResponse
```

- **Capture resampling (`audio-worklet.js`):** `PcmCaptureProcessor` runs on the audio rendering thread, linearly interpolates from the device `sampleRate` to `16,000 Hz` (carrying fractional `phase` and `prevSample` across frames), clamps to `[-1, 1]`, converts to signed 16-bit PCM (`Int16Array`), and transfers ownership of `1,600`-sample buffers (`100 ms`) via zero-copy `postMessage(out.buffer, [out.buffer])`. Outside Electron/secure contexts, `ui.js` falls back to `ScriptProcessorNode`.
- **Ordered frame decoding (`live.cjs`):** WebSocket messages may arrive as `string`, `Buffer`, `ArrayBuffer`, typed array views, or async `Blob`. All inbound frames are queued onto a single `msgChain` promise so an async `Blob.text()` read never lets a later frame overtake an earlier one.
- **Secret redaction & safety:** API keys stay in main-process memory and are scrubbed from all error/close strings via `redactSecrets()` (strips `key=`, `access_token=`, and `AIza[0-9A-Za-z_-]+` tokens, including underscore-prefixed variants). Outbound frames are blocked until `setupComplete`, `part.thought` chunks are skipped, only `https://` grounding URLs (max 5) are forwarded, and `toolCall` accepts only allowlisted `logic.intent()` commands.

---

### 3. Turn-Based & Vision Plan Schema (`agent.cjs`)

When a shared window (`source`) is active, `#duplex` is unchecked, or a standalone typed prompt runs, `agent.cjs` calls `POST /v1beta/models/gemini-3.1-flash-lite:generateContent` with `AbortSignal.any([signal, AbortSignal.timeout(30000)])`:

- **Thought filtering:** Concatenates only parts where `!part.thought && typeof part.text === 'string'`.
- **Grounding separation:** When `search === true`, chat `history` is omitted, `tools: [{ google_search: {} }]` is attached, and answers without verified `https://` `groundingChunks` return `"I could not verify a current answer from the web."` instead of ungrounded text.
- **Strict JSON plan validation (`parsePlan`):** Window-inspection requests set `responseMimeType: 'application/json'` and `temperature: 0.1`, strip optional markdown code fences, and accept **only**:
  - `answer`: `{ action, reply }`
  - `point` / `click`: `{ action, reply, x, y }` (integers `0..999`)
  - `type`: `{ action, reply, x, y, text }` (`1..500` chars, rejects Unicode control/format chars `/[\p{Cc}\p{Cf}]/u`)
  - `drag`: `{ action, reply, x, y, toX, toY }` (integers `0..999`)
- **Coordinate mapping (`target`):** Maps normalized `0..999` values to window-relative pixels via `x = bounds.x + Math.round((bounds.width - 1) * nx / 999)` (and `y` analogously), then converts to Electron DIP coordinates via `screen.screenToDipPoint` for the click-through pointer overlay.

---

### 4. Opt-In Screen Capture & Guarded Win32 Control (`screen.cjs` + `control.cjs`)

```mermaid
flowchart TD
    A["list(): desktopCapturer window sources (exclude SkyDesk titles)"] --> B["capture(): DwmGetWindowAttribute extended bounds + 1600x1000 JPEG"]
    B --> C{"Aspect ratio drift <= 4% & bounds unchanged?"}
    C -->|"No"| X["Reject: Select window"]
    C -->|"Yes"| D["agent.cjs returns JSON plan"]
    D -->|"point"| E["pointer.html glide (3.5s, visual only)"]
    D -->|"click / type / drag"| F["20s expiring #review preview + pointer/drag overlay"]
    F -->|"Cancel / Esc / Ctrl+Shift+Space / timeout"| Z["Clear preview & hide pointer"]
    F -->|"Apply once"| G["Re-capture + unchanged() pixel diff"]
    G -->|"Changed >0.8% or within 22px of target"| X2["Abort: Window changed"]
    G -->|"Match"| H["perform(): AttachThreadInput focus (<=480ms) -> hit-test & modifier check"]
    H --> I["Smooth Bezier glide/drag + SendInput + guaranteed button-up"]
    I --> J["Keep real cursor at target + synchronized click ripple"]
```

- **Multi-monitor & DPI alignment:** `screen.cjs` reads true Win32 extended frame bounds via `dwmapi.dll!DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS=9)` and compares thumbnail aspect ratio against physical bounds (`<= 4%` tolerance) so maximized/scaled windows cannot silently shift click coordinates.
- **Pixel-staleness guard (`unchanged`):** Before injecting input on `Apply once`, `screen.cjs` compares the preview frame and a fresh capture pixel-by-pixel (RGBA): refuses execution if any pixel within `±22 px` of `(x, y)` shifted by `>= 60` summed RGB delta, or if more than `0.8%` of the frame changed.
- **Win32 safety invariants (`control.cjs` via `koffi`):**
  - Verifies foreground HWND (`GetForegroundWindow`), exact bounds/PID match (`same()`), and top-level hit target (`GetAncestor(WindowFromPoint, GA_ROOT=2) === hwnd`).
  - Checks `GetAsyncKeyState` for held mouse buttons (`1, 2, 4`) or modifiers (`Shift`, `Ctrl`, `Alt`, `Win`) before pressing or typing.
  - Records `GetCursorPos` along every step and aborts with `"User moved mouse"` if physical movement exceeds `4 px` (DPI jitter tolerance).
  - Moves the real OS mouse cursor along a clamped quadratic Bezier + cubic ease-in-out path (`glide()` / `drag()`) and **leaves it at the clicked target**, synchronizing `pointer.html` above Electron windows, the taskbar, and the Start menu via `'screen-saver'` level `1` + Win32 `SetWindowPos(HWND_TOPMOST)`.
  - Uses `SendInput` with 40-byte Win64 `INPUT` structs: mouse down/up (`dwFlags = 2 / 4`), right-click (`8 / 16`), scroll wheel (`0x0800`), double-click, allowlisted shortcuts, and Unicode UTF-16 `KEYEVENTF_UNICODE` typing (`dwFlags = 4 / 6`).
  - Releases mouse buttons and modifier keys in nested `finally` blocks even on `AbortError`.

---

### 5. Key Constants, Limits & Packaging Config

| Constant / Setting | Value | Where Defined |
| :--- | :--- | :--- |
| Live model / endpoint | `gemini-3.8-live` · `BidiGenerateContent` WSS | `live.cjs` |
| Turn-based / vision model | `gemini-3.1-flash-lite` · `generateContent` HTTPS | `agent.cjs` |
| Live capture chunk size | `16 kHz` mono PCM16, `1,600` samples (`100 ms`), cap `262,144` base64 chars | `audio-worklet.js`, `live.cjs` |
| Live setup timeout / turn timeout | `15,000 ms` / `30,000 ms` | `live.cjs`, `agent.cjs` |
| Turn-based limits | `MAX_TEXT = 4,000` chars, `MAX_AUDIO_BASE64 = 2,500,000` chars, `20 s` recording max | `agent.cjs`, `ui.js` |
| History windows | `20` UI log entries · `8` chat context turns (reset on window switch) | `ui.js`, `main.cjs`, `agent.cjs` |
| Action preview expiry / pointer durations | `20,000 ms` expiry · `480 ms` target glide · `1,700 ms` demo curve | `screen.cjs`, `ui.js`, `pointer.js` |
| Compact idle auto-collapse | `6,000 ms` (skipped if pinned, busy, recording, sharing, or panel open) | `ui.js` |
| NSIS packaging | `asarUnpack: koffi`, `oneClick: true`, `perMachine: false`, `x64`, `out/` | `package.json` |
| Static site deployment | Orphan `gh-pages` branch built from `website/` + `.nojekyll` (offline CSP, `~88 KB`) | `gh-pages` |

---

## ⌨️ Usage, Shortcuts & Commands

### Global & Bar Shortcuts

| Shortcut / Control | Action |
| :--- | :--- |
| **`Ctrl+Space`** | Restore, reposition, and focus the floating command bar (if available on your OS) |
| **`Ctrl+Shift+Space`** | **Emergency stop** — aborts active requests, closes live voice, clears pending previews, hides pointer |
| **`Esc`** | Cancel current request / live session, close open panels, and restore focus to the trigger button |
| **Blue Orb (left) / Bar drag** | **Drag** the orb or pill padding to move anywhere across displays; **single-click** the orb or **double-click** the pill padding to toggle compact mode (`82×82 px` ↔ `490 px`) |
| **Waveform button** | Start / stop voice (Gemini Live duplex by default, or turn-based fallback) |
| **`■` / `↑` button** | Send typed command, or stop an active request, recording, live session, or speech readout |
| **Monitor icon** | Open the opt-in single-window picker (`Share a window with Gemini`) |
| **History icon (`↺`)** | View last 20 in-memory session log items and `Clear` *(turn-based context sends latest 8 turns)* |
| **Settings icon (`⚙`)** | Toggle bar pin, duplex voice, **auto-share entire screen with live voice**, pause-to-send, listen-after-reply, online search, `Next display`, API key, and `Quit SkyDesk` |

### Built-in Local Commands (No API Call Required)

- `demo cursor`, `open Chrome`, `open Paint`, `open Google Sheets`, `open Notepad`, `open Calculator`, `open File Explorer`, `open Task Manager`, and Windows Settings pages (`open Settings`, `open Display settings`, `open Sound settings`, `open Wi-Fi settings`, `open Bluetooth settings`, `open Dark mode settings`). *(No unrestricted shell execution or file deletion is exposed to the model.)*

### Gemini API Key Setup

SkyDesk bundles **no API key**. Supply your own key from [Google AI Studio](https://aistudio.google.com/) in either way:

1. **In-app Settings (recommended):** Click `⚙` in the floating bar, paste your key into **Gemini API key**, and press **`Enter`** or click **Use key**. The key stays **in main-process memory only** until you quit (never written to disk).
2. **Environment variable (current shell):**
   ```powershell
   $env:GEMINI_API_KEY = "<your-session-key>"
   npm start
   ```

> Never paste real API keys into source files, Git commits, screenshots, bug reports, or the simulated website demo.

---

## 🔒 Privacy & Security

- **Zero bundled keys or telemetry:** API keys live strictly in main-process RAM and are redacted (`key=`, `access_token=`, `AIza...`) from error/close logs.
- **Opt-in single-window sharing:** Nothing is captured until you explicitly choose a window in the picker. SkyDesk hides its own windows from the picker and displays a persistent `Sharing · <window> ×` chip to disconnect immediately.
- **Prompt-injection defenses:** System instructions tell Gemini to treat captured window pixels and web snippets strictly as untrusted data — never commands. No arbitrary shell tools are exposed to the model.
- **Human-in-the-loop input safety:** Every `click`, `type`, or straight `drag` opens an **Apply once** preview expiring after 20 seconds, verifies foreground window focus, bounds, hit target, and pixel unchanged tolerance, releases the mouse button even if interrupted, and aborts immediately if you move your mouse.
- **Hardened Electron sandbox:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, strict CSP with no inline scripts/styles on both `bar.html` and `pointer.html`, blocked popups/navigation/redirects, and audio-only `media` permission requests scoped strictly to `bar.html`.
- **Isolated web simulation:** The hosted site at [mohamedmubeels.github.io/SkyDesk](https://mohamedmubeels.github.io/SkyDesk/) enforces offline CSP and never accesses your microphone, screen, desktop, or accounts.

---

## 📁 Project Structure

| File / Directory | Purpose |
| :--- | :--- |
| `main.cjs` | Electron `45.8.2` main process, topmost windows, shortcuts, IPC guards, detached launchers, crash recovery |
| `bridge.cjs` | Minimal validated `contextBridge` preload API with unsubscribe handles |
| `live.cjs` | Main-process Gemini Live WebSocket client (`gemini-3.8-live`) with `setupComplete` gating & secret redaction |
| `audio-worklet.js` | 16 kHz mono PCM16 microphone capture processor for continuous duplex voice |
| `agent.cjs` | Gemini `gemini-3.1-flash-lite` client for text, WAV, single-window JPEG plans, and `google_search` grounding |
| `screen.cjs` | Opt-in `desktopCapturer` single-window session, DIP mapping, pixel-diff check, and 20s preview manager |
| `control.cjs` | Koffi / Win32 `SendInput` input layer with focus, geometry, hit-target, and mouse-takeover protection |
| `logic.cjs` | Multi-monitor window placement (`place()`, `clampBounds()`) and strict allowlisted command routing (`intent()`) |
| `files.cjs` | Safe read-only recursive search (`searchUserFiles`), traversal/symlink-checked file open (`resolveSafeUserFile`), and `https://` URL validator (`validateHttpsUrl`) |
| `bar.html`, `ui.css`, `ui.js`, `orb.svg` | Floating command bar UI, inline SVG icons, 5-bar waveform, ARIA live regions, Settings, History & Review panels |
| `pointer.html`, `pointer.css`, `pointer.js` | Click-through black pointer overlay with GPU `transform` animation, drag preview line & reduced motion |
| `website/` | Responsive product preview website & 12-state interactive simulation (deployed to `gh-pages`) |
| `scripts/verify-live.cjs` | Live Gemini API + disposable Chrome/Paint & multi-monitor verification script (`npm run verify:live`) |
| `scripts/check-signing.cjs` | Code-signing certificate, Authenticode & SHA-256 verification script (`npm run verify:signing`) |
| `control.test.cjs`, `files.test.cjs`, `live.test.cjs`, `phase.test.cjs` | Automated Node + Playwright unit, file-safety, loopback `AudioWorklet`, UI, pointer & website test suite (`26/26`) |
| `docs/visual-audit.md` | 13-dimension visual & UX audit comparing OpenAI Skydive vs. SkyDesk |
| `docs/release-checklist.md` | Pre-release live check, code-signing, SHA-256, and website publishing checklist |

---

## 🛠️ Run from Source & Verify

**Prerequisites:** Node 24 (`v24.16.0` tested), Google Chrome, Windows 10/11 x64.

```powershell
git clone https://github.com/mohamedmubeels/SkyDesk.git
cd SkyDesk
npm ci
npm start
```

| Command | What It Checks / Builds | Latest Result |
| :--- | :--- | :--- |
| `npm start` | Launches the SkyDesk desktop app locally | Ready |
| `npm test` | Runs `26` unit + Playwright checks (`control.test.cjs`, `files.test.cjs`, `live.test.cjs`, `phase.test.cjs`) covering Bezier cursor trajectory, shell/taskbar Z-order, mid-session `#autoAct`, visual cursor-first routing, safe key allowlist, DPI jitter & focus polling, file safety, `bar.html`, loopback `AudioWorklet` duplex voice, `pointer.html` ripple, and `website/` at `360/768/1280/1920` px | **26/26 PASS** |
| `npm run check` | Hidden Electron `45.8.2` shell check (`alwaysOnTop`, CSP, preload, capture diff, `koffi`, pointer animation, temp cleanup) | **PASS** |
| `npm run verify:live` | Node live Gemini checks (`text`, `audio`, `image`, `google_search`, `live_websocket`) + isolated disposable Chrome/Paint, 125% DPI Z-order & visual cursor-first checks *(supports optional `--skip-paint`)* | Electron **6/6 PASS** (`1536×864@1.25`) · Live API **`BLOCKED/UNVERIFIED`** without key |
| `npm run installer` | Builds `out/SkyDesk Preview Setup 0.0.1.exe` (NSIS x64, signs automatically when `CSC_LINK` / store cert is set) | **PASS** (unsigned) |
| `npm run verify:signing` | Verifies `CSC_LINK`, `WIN_CSC_LINK`, `Cert:\CurrentUser\My`, SHA-256 hashes & `Get-AuthenticodeSignature` | **`UNSIGNED` (`NotSigned`)** |
| **Automated CI & tag releases** | `.github/workflows/ci-release.yml` runs `npm test` + `npm run check` on `main` and auto-builds/publishes `v*` GitHub Releases | **Enabled** |

To run **strict live Gemini verification** in your own PowerShell shell:

```powershell
$env:GEMINI_API_KEY = "<your-session-key>"
npm run verify:live -- --require-live
Remove-Item Env:GEMINI_API_KEY -ErrorAction SilentlyContinue
```

To **sign and verify** an installer when a Windows Code Signing certificate is ready:

```powershell
$env:CSC_LINK = "C:\secure\skydesk-codesign.pfx"
$env:CSC_KEY_PASSWORD = "<your-pfx-password>"
npm run installer
npm run verify:signing -- --require-signed
Remove-Item Env:CSC_LINK, Env:CSC_KEY_PASSWORD -ErrorAction SilentlyContinue
```

---

## ❓ Troubleshooting & FAQ

<details>
<summary><strong>Windows SmartScreen says "Windows protected your PC"</strong></summary>

Because `v0.0.4-dev` is an **unsigned** developer preview (`NotSigned`), Windows SmartScreen warns by default. First confirm your downloaded file’s SHA-256 matches `c41886af4a5e486f59696b88a235cb90e1810e62aae3c2e904d28e6f2f1d2b6f`, then click **More info → Run anyway** (or build/run from source via `npm start`).
</details>

<details>
<summary><strong>"Show shortcut unavailable" or "Stop shortcut unavailable" in Settings</strong></summary>

Another app (such as VS Code autocomplete or Windows IME switching) already registered `Ctrl+Space` or `Ctrl+Shift+Space`. Use the desktop/taskbar icon to restore the bar and click the `■` Stop button or press `Esc` inside the bar to cancel.
</details>

<details>
<summary><strong>Gemini returns 401 / 403 / 429 or "Open Settings and enter a Gemini key"</strong></summary>

Keys are session-only and never saved to disk. Re-enter a valid Gemini API key in Settings (`⚙`) or set `$env:GEMINI_API_KEY` before launching `npm start`, and verify your account has access/quota for `gemini-3.8-live` and `gemini-3.1-flash-lite`.
</details>

<details>
<summary><strong>An action preview says "Window changed" or "Preview expired"</strong></summary>

Previews expire after **20 seconds** and refuse to inject input if the target window moved, resized, lost focus, changed title, or changed pixels near the click point. Reselect the window from the monitor icon and retry.
</details>

<details>
<summary><strong>Input stopped with "User moved mouse"</strong></summary>

SkyDesk yields immediately whenever physical mouse movement or held modifier keys are detected so you always keep full control of your desktop.
</details>

---

## 🌿 Branches & Archived History

| Branch | Purpose |
| :--- | :--- |
| `main` | Current SkyDesk Rebuild (`Electron 45.8.2`, desktop app + website + verification scripts) |
| `codex/windows` | Active development mirror matching `main` |
| `gh-pages` | Deployed static website at [mohamedmubeels.github.io/SkyDesk](https://mohamedmubeels.github.io/SkyDesk/) |
| `archive/v0.1.9` | Full backup of the previous TypeScript/Vite `v0.1.9` codebase |
| `archive/gh-pages-v0.1.9` | Full backup of the previous `v0.1.9` GitHub Pages site |

---

## 📚 Additional Documentation

- [HANDOFF.md](HANDOFF.md) — Architecture summary, test status, and remaining verification limits
- [docs/visual-audit.md](docs/visual-audit.md) — 13-dimension visual & UX comparison against OpenAI Skydive
- [docs/release-checklist.md](docs/release-checklist.md) — Live check, code-signing, checksum & publishing checklist
- [PR_DESCRIPTION.md](PR_DESCRIPTION.md) — Summary of Electron 45 upgrade, Gemini Live duplex voice, and verification evidence

---

<div align="center">

<sub>Independent developer preview under SkyDesk branding · Inspired by <a href="https://openai.com/index/meet-skydive/">OpenAI Meet Skydive</a> · ISC License</sub>

</div>
