# SkyDesk Windows Release & Signing Checklist

Use this checklist before publishing a signed Windows x64 installer or enabling the download link on `website/index.html`.

---

## 1. Pre-flight Hygiene & Secret Safety

- [ ] Confirm clean working tree on the release branch (`git status` shows no untracked logs, `.env`, or temp artifacts).
- [ ] Verify no API keys, `?key=` WebSocket URLs, or `AIza...` tokens appear in source files, tests, docs, screenshots, or commit history.
- [ ] Confirm `npm test` (17/17) and `npm run check` (`Hidden Electron check passed`) pass cleanly on Electron `45.8.2`.

---

## 2. Live Gemini API & Disposable Desktop Verification

Live Gemini checks (`text`, `audio`, `image`, `google_search`, `live_websocket`) are **`BLOCKED/UNVERIFIED`** until a real key is supplied in the shell environment (never commit keys to disk):

1. Set `GEMINI_API_KEY` in the current PowerShell session only:
   ```powershell
   $env:GEMINI_API_KEY = "<your-session-key>"
   ```
2. Run the strict live + disposable desktop verification runner:
   ```powershell
   npm run verify:live -- --require-live
   ```
   - Confirm Node stage passes all 5 checks (`text`, `audio`, `image`, `google_search`, `live_websocket`).
   - Confirm Electron stage passes `synthetic_jpeg_decode`, `multi_monitor_place`, `disposable_chrome`, and `disposable_paint`, and leaves zero lingering disposable processes.
3. Clear the environment variable when done:
   ```powershell
   Remove-Item Env:GEMINI_API_KEY -ErrorAction SilentlyContinue
   ```
4. Perform interactive manual QA using **disposable windows only** (never personal apps/tabs):
   - Continuous duplex voice (`gemini-3.8-live`) with real microphone & speakers (verify barge-in / echo cancellation and `run_desktop_command` allowlist).
   - Shared-window (`source`) turn-based voice + `Apply once` review on a disposable Chrome/Paint/blank Sheets window.
   - Multi-monitor & mixed-DPI switching via Settings -> `Next display` if multiple physical displays are attached.

---

## 3. Windows Code Signing & NSIS Installer Build

Currently, `out/SkyDesk Preview Setup 0.0.1.exe` is **`UNSIGNED`** (`Authenticode Status: NotSigned`) because `CSC_LINK` / `WIN_CSC_LINK` are unset and `Cert:\CurrentUser\My` has no Code Signing certificate (`EKU 1.3.6.1.5.5.7.3.3`).

1. Provision a Windows Code Signing certificate:
   - **PFX file / base64 (`CSC_LINK`):** Set `CSC_LINK` (or `WIN_CSC_LINK`) to the `.pfx`/`.p12` path or base64 payload and `CSC_KEY_PASSWORD` (or `WIN_CSC_KEY_PASSWORD`) to the certificate password in the local signing shell (never commit to Git):
     ```powershell
     $env:CSC_LINK = "C:\secure\skydesk-codesign.pfx"
     $env:CSC_KEY_PASSWORD = "<pfx-password>"
     ```
   - **EV Hardware Token / Windows Certificate Store:** Attach the token and ensure the certificate is present in `Cert:\CurrentUser\My` with EKU `1.3.6.1.5.5.7.3.3` and `HasPrivateKey = True` (configure `win.signtoolOptions` / `certificateSubjectName` or `certificateSha1` in `package.json` if multiple certs exist).
2. Rebuild the Windows x64 NSIS installer and unpacked executable:
   ```powershell
   npm run installer
   ```
   *(Note: `package.json` leaves `electron-builder` default signing enabled so `CSC_LINK` / store certs sign both `out/win-unpacked/SkyDesk Preview.exe` and `out/SkyDesk Preview Setup 0.0.1.exe` automatically.)*
3. Verify the Authenticode signature and record the exact SHA-256 hash:
   ```powershell
   npm run verify:signing -- --require-signed
   ```
   - Confirm exit code `0`.
   - Confirm **both** `out\SkyDesk Preview Setup 0.0.1.exe` and `out\win-unpacked\SkyDesk Preview.exe` report `Authenticode Status: Valid`, a valid `Signer` subject, a `Timestamp` authority, and `Overall Signing Check: SIGNED`.
   - Record the new installer SHA-256 from `verify:signing` output.
4. Clear signing secrets from the shell environment after verification:
   ```powershell
   Remove-Item Env:CSC_LINK, Env:CSC_KEY_PASSWORD, Env:WIN_CSC_LINK, Env:WIN_CSC_KEY_PASSWORD -ErrorAction SilentlyContinue
   ```

---

## 4. Website Download Activation (`website/index.html`)

**Do not enable `#download-btn` until a validly signed installer has been uploaded to the release host and verified.**

1. Upload the signed `SkyDesk Preview Setup <version>.exe` to your release hosting / GitHub Release.
2. Verify the uploaded artifact's HTTPS URL and confirm its downloaded SHA-256 matches `npm run verify:signing`.
3. Update `#download-config` and the `#download` card text in `website/index.html`:
   - `data-download-url="<https://...verified-installer-url...>"`
   - `data-release-version="<version>"`
   - `data-release-sha256="<verified-64-char-hex-sha256>"`
   - `data-release-verified="true"`
   - Update `#download-status`, `#download-version`, `#download-sha256`, and `#download-btn` (`aria-disabled="false"` and `href` synced with `website/demo.js` config handling).
4. Re-run `npm test` to confirm `website/index.html` passes all Playwright simulation and layout checks across `360`, `768`, `1280`, and `1920` px.

---

## 5. Explicit Confirmation Gate (Publishing)

- [ ] Obtain **explicit user confirmation** before running `git push`, opening/merging a GitHub PR, publishing a GitHub Release, or deploying `website/` to public hosting.
- [ ] Do not modify or delete unrelated worktrees (e.g. `SkyDesk-Web`) or personal files.
