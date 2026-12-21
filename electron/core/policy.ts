import type { ActionRecord, DesktopAction } from "../shared/types";

export const RISKY_WORD_RE =
  /\b(send|submit|delete|remove|erase|purchase|buy|pay|payment|checkout|order|publish|post|tweet|transfer|book|subscribe|unsubscribe|drop|truncate|confirm|sign|archive|reset|message|msg|email|mail|sms|dm|whatsapp|telegram|slack|discord|upload|uninstall|refund|withdraw|approve|grant|merge|deploy|release|shutdown|reboot)\b/i;

export const DANGEROUS_TYPED_RE =
  /(?:(?:^|[;&|`\r\n(\s])["']?(?:(?:[a-z]:|%[a-z0-9_]+%|\\\\[^\\\s]+\\[^\\\s]+)[\\/][^\s;|&`"']*[\\/])?(?:cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?)["']?\b.*(?:-e\b|-enc\b|-encodedcommand\b|-c\b|-command\b|-file\b|\bdel\b|\berase\b|\brm\b|\bremove-item\b|\bstart-process\b|\bsaps\b|\binvoke-webrequest\b|\binvoke-restmethod\b|\biwr\b|\birm\b|\bdownloadstring\b|\bclear-content\b|\bclc\b|\bset-executionpolicy\b|\bset-mppreference\b|\bclear-eventlog\b|\bremove-localuser\b|\bnew-object\b|\/[ck]\s+["']?(?:del|erase|rd|rmdir|format|reg|shutdown|schtasks|icacls|diskpart|bcdedit|winget)|invoke-expression|\biex\b|set-content|out-file)|\b(?:rm\s+-[a-z]*[rf]|(?:del|erase)(?:\s+[^\r\n;&|]+|\/[fqsa])|r(?:mdir|d)\s+(?:\/[sq]\s+)*\/s|(?:remove-item|ri)\b(?:\s+[^\r\n;&|]+|.*-(?:rec(?:urse)?|fo(?:rce)?))|(?:set|clear)-content\b|out-file\b|(?:stop-process|spps)\b|invoke-expression\b|\biex\b|winget\s+(?:uninstall|install)\b|robocopy\b[^\r\n]*\/mir\b|(?:net\s+user|netsh|regedit|cscript|wscript)\b|(?:python|node)\s+-[ce]\b|(?:curl|irm|iwr)\b[^|\r\n]*\|\s*(?:iex|invoke-expression|sh|bash|cmd|python|node|powershell|pwsh)\b|format\s+[a-z]:|diskpart\b|shutdown\b|restart-computer\b|stop-computer\b|reg\s+(?:delete|add)\b|schtasks\b|icacls\b|takeown\b|cipher\s+\/w|bcdedit\b|mshta(?:\.exe)?\b|rundll32(?:\.exe)?\b|regsvr32(?:\.exe)?\b|certutil(?:\.exe)?\b|bitsadmin(?:\.exe)?\b|wmic(?:\.exe)?\b|taskkill(?:\.exe)?\b|vssadmin(?:\.exe)?\b|wsl(?:\.exe)?\b|sc(?:\.exe)?\s+(?:delete|create|config|stop)\b|git\s+(?:reset\s+--hard|push\s+-f|push\s+--force|clean\s+-[a-z]*f)|npm\s+publish\b|kubectl\s+delete\b|terraform\s+destroy\b))/i;

export const SEMANTIC_RISK_RE =
  /\b(send|submit|delete|remove|trash|buy|pay|payment|checkout|post|publish|tweet|book|subscribe|confirm|sign|sign[\s-]?out|log[\s-]?out|unsubscribe|archive|reset|erase|purchase|order|transfer|withdraw|deactivate|revoke|discard|clear\s+(?:all|history|data)|uninstall|approve|grant|merge|deploy|release|refund|upload|drop|truncate|shutdown|reboot|email|mail|message|msg|sms|dm|whatsapp|telegram|slack|discord|password|api[\s_-]?key|secret|credential|cvv|ssn)\b/i;

export const DANGEROUS_CHORDS = new Set([
  "ctrl+shift+delete",
  "shift+delete",
  "alt+f4",
  "ctrl+alt+delete",
  "meta+delete",
  "ctrl+w",
  "ctrl+shift+w",
  "ctrl+f4",
  "ctrl+q",
  "ctrl+shift+q",
  "ctrl+shift+escape",
  "meta+r",
  "meta+x",
  "meta+l",
]);

function matchesDangerousChord(chord: string): boolean {
  if (DANGEROUS_CHORDS.has(chord)) return true;
  const parts = new Set(chord.split("+").filter(Boolean));
  for (const dangerous of DANGEROUS_CHORDS) {
    const req = dangerous.split("+").filter(Boolean);
    if (req.length >= 2 && req.every((tok) => parts.has(tok))) {
      return true;
    }
  }
  return false;
}

const MODIFIER_ORDER: Record<string, number> = {
  ctrl: 0,
  alt: 1,
  shift: 2,
  meta: 3,
};

export interface RiskAssessment {
  requiresApproval: boolean;
  kind: "none" | "risky-action" | "dangerous-chord" | "mcp-write" | "credential-guard";
  title: string;
  reason: string;
  summary: string;
}

/** Normalize zero-width/format characters and repeated spaces before checking dangerous text commands. */
export function normalizeForSecurityCheck(text: string): string {
  return String(text || "")
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\r\n]+/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** De-obfuscate inline quote/caret/backtick splits and partial-word quoting in shell commands. */
export function normalizeShellCommandForCheck(text: string): string {
  let out = normalizeForSecurityCheck(text);
  for (let pass = 0; pass < 2; pass += 1) {
    out = out
      .replace(/(?<=^|\s|["'`])\^+(?=[a-z0-9\-/"'`\\])/gi, "")
      .replace(/\^+(?=["'`\s]|$)/g, "")
      .replace(/(?<=[a-z0-9\-/])["'`^]+(?=[a-z0-9\-/])/gi, "")
      .replace(/(^|\s)["'`]([a-z0-9._\\/:=*-]{1,64})["'`](?=\s|$)/gi, "$1$2")
      .replace(/(?<=[a-z0-9\-/])["'`]+(?=\s|$)/gi, "")
      .replace(/(?<=^|\s)["'`]+(?=[a-z0-9\-/])/gi, "");
  }
  return out.slice(0, 4096);
}

/** Redact common API keys, tokens, credentials, and query secrets before logging or rendering diagnostics. */
export function scrubSecrets(text: string): string {
  return String(text || "")
    .replace(/\bAIza[0-9A-Za-z\-_]{20,}\b/g, "[REDACTED_GOOGLE_KEY]")
    .replace(/\bya29\.[0-9A-Za-z\-_]{20,}/g, "[REDACTED_OAUTH_TOKEN]")
    .replace(/\bGOCSPX-[0-9A-Za-z\-_]{16,}/g, "[REDACTED_GOOGLE_SECRET]")
    .replace(/\bsk-(?:proj-|or-v1-|live-|test-)?[0-9A-Za-z\-_]{16,}/g, "[REDACTED_API_KEY]")
    .replace(/\brk_live_[0-9A-Za-z\-_]{16,}/g, "[REDACTED_API_KEY]")
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[0-9A-Za-z_]{16,}/g, "[REDACTED_GH_TOKEN]")
    .replace(/\b(?:xox[baprs]|glpat|hf)_[0-9A-Za-z\-_]{16,}/g, "[REDACTED_TOKEN]")
    .replace(/\bxox[baprs]-[0-9A-Za-z\-_]{16,}/g, "[REDACTED_TOKEN]")
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]")
    .replace(/\beyJ[A-Za-z0-9\-_]{10,}\.eyJ[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{10,}\b/g, "[REDACTED_JWT]")
    .replace(/\b(?:Bearer|Basic)\s+[0-9A-Za-z.\-_+/=]{12,}/gi, (m) => `${m.split(/\s+/)[0]} [REDACTED_TOKEN]`)
    .replace(
      /([?&#](?:key|api_?key|access_?token|id_?token|refresh_?token|client_?secret|token|secret|password|sig)=)[^&#\s]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /\b((?:(?:x[-_](?:goog[-_])?)?(?:openai|gemini|anthropic|openrouter|aws[-_]secret|api|access|auth|client|id|refresh))[a-z0-9_-]{0,48}(?:key|token|secret)["']?\s*[=:]\s*["']?)[^\s"',;}]{8,}/gi,
      "$1[REDACTED]",
    );
}

function canonicalKeyToken(raw: string): string {
  const k = raw.trim().toLowerCase();
  if (k === "control" || k === "ctl" || k === "primary" || k === "lctrl" || k === "rctrl") return "ctrl";
  if (k === "lalt" || k === "ralt" || k === "option" || k === "opt") return "alt";
  if (k === "lshift" || k === "rshift") return "shift";
  if (k === "win" || k === "windows" || k === "super" || k === "cmd" || k === "lwin" || k === "rwin") {
    return "meta";
  }
  if (k === "del") return "delete";
  if (k === "esc") return "escape";
  if (k === "return") return "enter";
  return k;
}

export function normalizeChord(keys: string): string {
  const tokens = String(keys || "")
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s*\+\s*/g, "+")
    .split("+")
    .map(canonicalKeyToken)
    .filter(Boolean);

  const mods: string[] = [];
  const rest: string[] = [];
  for (const tok of tokens) {
    if (Object.hasOwn(MODIFIER_ORDER, tok)) {
      if (!mods.includes(tok)) mods.push(tok);
    } else {
      rest.push(tok);
    }
  }
  mods.sort((a, b) => MODIFIER_ORDER[a] - MODIFIER_ORDER[b]);
  return [...mods, ...rest].join("+");
}

function recentTypedText(history: ActionRecord[] = []): string {
  return history
    .slice(-5)
    .filter((r) => r.ok && r.action.type === "type")
    .map((r) => (r.action.type === "type" ? r.action.text : ""))
    .join("\n");
}

function recentContiguousTypedText(history: ActionRecord[] = []): {
  edited: string;
  accumulated: string;
} {
  let edited = "";
  let accumulated = "";
  for (const rec of history.slice(-32)) {
    if (!rec.ok) continue;
    if (rec.action.type === "wait" || rec.action.type === "move" || rec.action.type === "annotate") {
      continue;
    }
    if (rec.action.type === "key") {
      const chord = normalizeChord(rec.action.keys);
      if (chord === "space" || chord === "tab") {
        edited += " ";
        accumulated += " ";
        continue;
      }
      if (chord === "backspace") {
        edited = edited.slice(0, -1);
        continue;
      }
      const shiftedChar = /^shift\+([a-z0-9])$/.exec(chord);
      if (shiftedChar) {
        const ch = shiftedChar[1];
        edited += ch;
        accumulated += ch;
        continue;
      }
      if (/^[a-z0-9\-/\\.:]$/.test(chord)) {
        edited += chord;
        accumulated += chord;
        continue;
      }
      if (chord === "left" || chord === "right" || chord === "home" || chord === "end") {
        continue;
      }
      edited = "";
      accumulated = "";
      continue;
    }
    if (rec.action.type === "type") {
      if (rec.action.submit || /[\r\n]/.test(rec.action.text)) {
        edited = "";
        accumulated = "";
        continue;
      }
      edited = (edited + rec.action.text).slice(-400);
      accumulated = (accumulated + rec.action.text).slice(-400);
      continue;
    }
    edited = "";
    accumulated = "";
  }
  return { edited, accumulated };
}

export function describeDesktopAction(action: DesktopAction): string {
  switch (action.type) {
    case "move":
      return `Move pointer to (${Math.round(action.x)}, ${Math.round(action.y)})`;
    case "click":
    case "double_click":
    case "right_click": {
      const verb =
        action.type === "double_click"
          ? "Double-click"
          : action.type === "right_click"
            ? "Right-click"
            : "Click";
      const target = action.target ? ` "${action.target.slice(0, 48)}"` : "";
      return `${verb}${target} at (${Math.round(action.x)}, ${Math.round(action.y)})`;
    }
    case "drag":
      return `Drag from (${Math.round(action.from_x)}, ${Math.round(action.from_y)}) to (${Math.round(action.to_x)}, ${Math.round(action.to_y)})`;
    case "scroll":
      return `Scroll ${action.dy >= 0 ? "down" : "up"} (${Math.abs(action.dy)})`;
    case "type": {
      const scrubbed = scrubSecrets(action.text);
      return `Type "${scrubbed.slice(0, 60)}${scrubbed.length > 60 ? "…" : ""}"`;
    }
    case "key":
      return `Press ${normalizeChord(action.keys)}`;
    case "launch":
      return `Launch ${action.app}${action.browser === "chrome" ? " in Chrome" : ""}`;
    case "annotate":
      return `Show ${action.kind}${action.text ? `: "${action.text.slice(0, 40)}"` : ""}`;
    case "numbers":
      return `Show ${action.points.length} target markers`;
    case "clear_annotations":
      return "Clear overlay annotations";
    case "wait":
      return `Wait ${action.ms ?? 400} ms`;
    case "mcp_call":
      return `Run plugin ${action.pluginId}.${action.tool}`;
    case "done":
      return action.summary;
  }
}

export function assessActionRisk(
  action: DesktopAction,
  options: {
    task: string;
    history?: ActionRecord[];
    controlLabel?: string;
    isPasswordField?: boolean;
    mcpRequiresApproval?: boolean;
  },
): RiskAssessment {
  const safe: RiskAssessment = {
    requiresApproval: false,
    kind: "none",
    title: "",
    reason: "",
    summary: describeDesktopAction(action),
  };

  if (
    options.isPasswordField &&
    (action.type === "type" ||
      action.type === "click" ||
      action.type === "double_click" ||
      action.type === "right_click" ||
      action.type === "drag" ||
      action.type === "key")
  ) {
    return {
      requiresApproval: true,
      kind: "credential-guard",
      title: "Password field protected",
      reason: "SkyDesk pauses before interacting with password or credential inputs.",
      summary: describeDesktopAction(action),
    };
  }

  if (action.type === "launch") {
    const trimmed = action.app.trim();
    if (/^(?:cmd|powershell|pwsh)$/i.test(trimmed) || /^https:\/\//i.test(trimmed)) {
      return {
        requiresApproval: true,
        kind: "risky-action",
        title: /^https:\/\//i.test(trimmed) ? "Open external URL?" : `Open ${trimmed}?`,
        reason: /^https:\/\//i.test(trimmed)
          ? "Opening external links in your browser requires confirmation."
          : "Launching a command shell requires explicit confirmation.",
        summary: describeDesktopAction(action),
      };
    }
  }

  if (action.type === "mcp_call" && options.mcpRequiresApproval !== false) {
    return {
      requiresApproval: true,
      kind: "mcp-write",
      title: "Approve plugin action?",
      reason: `Plugin "${action.pluginId}" requested "${action.tool}", which modifies files or system state.`,
      summary: describeDesktopAction(action),
    };
  }

  const riskyTaskOrTyped =
    RISKY_WORD_RE.test(normalizeForSecurityCheck(options.task)) ||
    RISKY_WORD_RE.test(normalizeForSecurityCheck(recentTypedText(options.history)));

  if (action.type === "key") {
    const chord = normalizeChord(action.keys);
    if (matchesDangerousChord(chord)) {
      return {
        requiresApproval: true,
        kind: "dangerous-chord",
        title: `Press ${chord}?`,
        reason: "This keyboard shortcut can permanently delete items, launch system shells, or close an active window.",
        summary: describeDesktopAction(action),
      };
    }
    const { edited, accumulated } = recentContiguousTypedText(options.history);
    const keyChar =
      chord === "space" || chord === "tab"
        ? " "
        : /^shift\+([a-z0-9])$/.test(chord)
          ? chord.slice(6)
          : /^[a-z0-9\-/\\.:]$/.test(chord)
            ? chord
            : "";
    if (keyChar) {
      const nextEdited = normalizeShellCommandForCheck(`${edited}${keyChar}`);
      const nextAccum = normalizeShellCommandForCheck(`${accumulated}${keyChar}`);
      if (DANGEROUS_TYPED_RE.test(nextEdited) || DANGEROUS_TYPED_RE.test(nextAccum)) {
        return {
          requiresApproval: true,
          kind: "risky-action",
          title: "Approve destructive command?",
          reason: "The key sequence looks like a destructive shell or system command.",
          summary: describeDesktopAction(action),
        };
      }
    }
    if (chord === "enter" || chord === "ctrl+enter" || chord === "shift+enter") {
      if (
        DANGEROUS_TYPED_RE.test(normalizeShellCommandForCheck(edited)) ||
        DANGEROUS_TYPED_RE.test(normalizeShellCommandForCheck(accumulated))
      ) {
        return {
          requiresApproval: true,
          kind: "risky-action",
          title: "Approve destructive command?",
          reason: "Pressing Enter would run a destructive shell or system command.",
          summary: describeDesktopAction(action),
        };
      }
      if (riskyTaskOrTyped || RISKY_WORD_RE.test(normalizeForSecurityCheck(edited))) {
        return {
          requiresApproval: true,
          kind: "risky-action",
          title: "Confirm before submitting?",
          reason: "Your request or typed text involves sending, submitting, or modifying live data.",
          summary: describeDesktopAction(action),
        };
      }
    }
  }

  if (action.type === "type") {
    const normalizedText = normalizeShellCommandForCheck(action.text);
    const { edited, accumulated } = recentContiguousTypedText(options.history);
    const splitEdited = normalizeShellCommandForCheck(`${edited}${action.text}`);
    const splitAccum = normalizeShellCommandForCheck(`${accumulated}${action.text}`);
    const lines = [
      ...normalizedText.split("\n"),
      ...splitEdited.split("\n"),
      ...splitAccum.split("\n"),
    ];
    if (lines.some((line) => DANGEROUS_TYPED_RE.test(line))) {
      return {
        requiresApproval: true,
        kind: "risky-action",
        title: "Approve destructive command?",
        reason: "The text looks like a destructive shell or system command.",
        summary: describeDesktopAction(action),
      };
    }
    if ((action.submit || /[\r\n]/.test(action.text)) && riskyTaskOrTyped) {
      return {
        requiresApproval: true,
        kind: "risky-action",
        title: "Confirm before submitting typed input?",
        reason: "Submitting this form may send or modify live data.",
        summary: describeDesktopAction(action),
      };
    }
  }

  if ("effect" in action && typeof action.effect === "string" && action.effect.trim()) {
    return {
      requiresApproval: true,
      kind: "risky-action",
      title: action.effect.trim(),
      reason: "This step has an external or irreversible side effect.",
      summary: describeDesktopAction(action),
    };
  }

  if (action.type === "click" || action.type === "double_click" || action.type === "right_click") {
    const combinedLabel = normalizeForSecurityCheck([action.target, options.controlLabel].filter(Boolean).join(" "));
    if (combinedLabel && SEMANTIC_RISK_RE.test(combinedLabel)) {
      return {
        requiresApproval: true,
        kind: "risky-action",
        title: `Allow clicking "${(options.controlLabel || action.target || "").trim()}"?`,
        reason: "This control label indicates a send, delete, payment, or account change.",
        summary: describeDesktopAction(action),
      };
    }
  }

  return safe;
}
