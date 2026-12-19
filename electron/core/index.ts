export {
  checkUserTakeover,
  distance,
  easeOutCubic,
  isUserMousePressed,
  isUserTyping,
  movedDuringAction,
  pressedVirtualKeys,
} from "./input-guard";
export {
  DEFAULT_ASSISTANT_NAME,
  DEFAULT_HOTKEY,
  KeyVaultStore,
  sanitizeAssistantName,
  validateHotkeyAccelerator,
  type SecretProvider,
  type StorageCrypto,
} from "./key-vault";
export { McpPluginHost, type PluginManifestEntry } from "./mcp-host";
export { LocalOcrEngine, bgraToRgba, isolateBrightUiText, matchTextLabel, type OcrTarget } from "./ocr";
export {
  DANGEROUS_CHORDS,
  DANGEROUS_TYPED_RE,
  RISKY_WORD_RE,
  SEMANTIC_RISK_RE,
  assessActionRisk,
  describeDesktopAction,
  normalizeChord,
  normalizeForSecurityCheck,
  scrubSecrets,
  type RiskAssessment,
} from "./policy";
export { createWin32Driver, minimumJerk, type ActiveWindowInfo, type VirtualScreenBounds, type Win32Driver } from "./win32-driver";
export {
  closeUiaWorker,
  findControlAtPoint,
  findControlByName,
  probeControlAtPoint,
  probeFocusedControl,
  snapshotActiveWindow,
  type UiaControl,
  type UiaProbeResult,
  type UiaSnapshot,
} from "./win32-uia";
export { launchWindowsApp, listSupportedApps } from "./windows-apps";
