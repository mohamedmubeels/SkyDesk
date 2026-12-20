import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { PluginStatus } from "../shared/types";

export interface PluginManifestEntry {
  id: string;
  name: string;
  kind: "native-win32" | "native-uia" | "wasm" | "mcp-stdio" | "native-windows";
  enabled: boolean;
  capabilities: string[];
  package?: string;
  requireApprovalFor?: string[];
}

const SAFE_READONLY_FS_TOOLS = new Set([
  "read_file",
  "read_text_file",
  "read_media_file",
  "read_multiple_files",
  "list_directory",
  "list_directory_with_sizes",
  "directory_tree",
  "search_files",
  "get_file_info",
  "list_allowed_directories",
]);

interface PluginManifest {
  version: number;
  plugins: PluginManifestEntry[];
}

interface ConnectedMcpServer {
  entry: PluginManifestEntry;
  client: Client;
  transport: StdioClientTransport;
  tools: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>;
}

const MCP_CONNECT_TIMEOUT_MS = 20_000;
const MCP_OP_TIMEOUT_MS = 20_000;

export class McpPluginHost {
  private manifest: PluginManifest = { version: 1, plugins: [] };
  private servers = new Map<string, ConnectedMcpServer>();
  private errors = new Map<string, string>();
  private initLock: Promise<void> = Promise.resolve();
  private sessionGen = 0;
  private disposed = false;
  private readonly defaultTimeoutMs: number;

  constructor(
    private readonly manifestPath: string,
    options?: { timeoutMs?: number },
  ) {
    this.defaultTimeoutMs =
      typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : MCP_CONNECT_TIMEOUT_MS;
  }

  loadManifest(): PluginManifestEntry[] {
    if (!existsSync(this.manifestPath)) return [];
    const parsed = JSON.parse(readFileSync(this.manifestPath, "utf8")) as unknown;
    if (!isPlainObject(parsed) || !Array.isArray(parsed.plugins)) {
      throw new Error("Invalid plugin manifest structure.");
    }
    const validEntries = parsed.plugins.filter(
      (entry): entry is PluginManifestEntry =>
        isPlainObject(entry) &&
        typeof entry.id === "string" &&
        typeof entry.name === "string" &&
        typeof entry.kind === "string" &&
        typeof entry.enabled === "boolean" &&
        Array.isArray(entry.capabilities),
    );
    this.manifest = {
      version: typeof parsed.version === "number" ? parsed.version : 1,
      plugins: validEntries,
    };
    return validEntries;
  }

  initialize(
    enabledOverrides: Record<string, boolean> = {},
    allowedFsRoots: string[] = [join(homedir(), "Documents"), join(homedir(), "Desktop")],
    options?: { timeoutMs?: number },
  ): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const myGen = ++this.sessionGen;
    const safeOverrides = isPlainObject(enabledOverrides) ? { ...enabledOverrides } : {};
    const safeRoots = Array.isArray(allowedFsRoots) ? [...allowedFsRoots] : [];
    const opTimeoutMs =
      typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : this.defaultTimeoutMs;

    const run = this.initLock.then(async () => {
      if (this.disposed || myGen !== this.sessionGen) return;
      const entries = this.loadManifest();
      await this.closeActiveServers();
      this.errors.clear();
      if (this.disposed || myGen !== this.sessionGen) return;

      for (const entry of entries) {
        if (this.disposed || myGen !== this.sessionGen) return;
        const override = Object.hasOwn(safeOverrides, entry.id) ? safeOverrides[entry.id] : undefined;
        const enabled = typeof override === "boolean" ? override : entry.enabled;
        if (!enabled || entry.kind !== "mcp-stdio") continue;
        if (entry.package === "@modelcontextprotocol/server-filesystem") {
          await this.connectFilesystemMcp(entry, safeRoots, myGen, opTimeoutMs);
        }
      }
    });
    this.initLock = run.catch(() => {});
    return run;
  }

  waitUntilReady(): Promise<void> {
    return this.initLock;
  }

  private async connectFilesystemMcp(
    entry: PluginManifestEntry,
    roots: string[],
    expectedGen: number,
    timeoutMs: number = this.defaultTimeoutMs,
  ): Promise<void> {
    const safeRoots = roots
      .filter((r): r is string => typeof r === "string" && r.trim().length > 0)
      .map((r) => resolve(r))
      .filter((r) => {
        try {
          return existsSync(r) && statSync(r).isDirectory();
        } catch {
          return false;
        }
      });

    if (safeRoots.length === 0) {
      this.errors.set(entry.id, "No valid filesystem directories found to expose.");
      return;
    }

    const appRoot = resolveAppRoot();
    const serverScript = appRoot
      ? resolve(appRoot, "node_modules", "@modelcontextprotocol", "server-filesystem", "dist", "index.js")
      : "";

    if (!serverScript || !existsSync(serverScript)) {
      this.errors.set(entry.id, "Missing @modelcontextprotocol/server-filesystem entrypoint.");
      return;
    }

    const { Client } = require("@modelcontextprotocol/sdk/client/index.js") as typeof import("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport, getDefaultEnvironment } = require("@modelcontextprotocol/sdk/client/stdio.js") as typeof import("@modelcontextprotocol/sdk/client/stdio.js");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverScript, "--", ...safeRoots],
      env: {
        ...getDefaultEnvironment(),
        // Ensure Electron executable runs child MCP scripts as plain Node.js.
        ELECTRON_RUN_AS_NODE: "1",
      },
      stderr: "ignore",
    });

    const client = new Client({ name: "skydesk-host", version: "0.1.0" });
    try {
      await withTimeout(client.connect(transport), timeoutMs, "MCP connect timed out");
      if (this.disposed || expectedGen !== this.sessionGen) {
        await transport.close().catch(() => {});
        return;
      }
      const list = await withTimeout(client.listTools(), timeoutMs, "MCP listTools timed out");
      if (this.disposed || expectedGen !== this.sessionGen) {
        await transport.close().catch(() => {});
        return;
      }
      this.servers.set(entry.id, {
        entry,
        client,
        transport,
        tools: (list.tools ?? []).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
        })),
      });
      this.errors.delete(entry.id);
    } catch (err) {
      this.errors.set(entry.id, err instanceof Error ? err.message : String(err));
      try {
        await withTimeout(transport.close(), 2000, "MCP transport close timed out");
      } catch {
        // Ignore
      }
    }
  }

  requiresApproval(pluginId: string, toolName: string): boolean {
    const entry = this.manifest.plugins.find((p) => p.id === pluginId);
    if (!entry) return true;
    const explicitlyFlagged = (entry.requireApprovalFor ?? []).includes(toolName);
    if (explicitlyFlagged) return true;
    if (pluginId === "mcp-filesystem") {
      return !SAFE_READONLY_FS_TOOLS.has(toolName);
    }
    if (entry.kind === "mcp-stdio") {
      // Fail closed for any unknown future MCP plugin tool.
      return true;
    }
    return false;
  }

  listPlugins(enabledOverrides: Record<string, boolean> = {}): PluginStatus[] {
    return this.manifest.plugins.map((entry) => {
      const enabled = Object.hasOwn(enabledOverrides, entry.id)
        ? enabledOverrides[entry.id]
        : entry.enabled;
      const connectedMcp = this.servers.get(entry.id);
      const tools =
        entry.kind === "mcp-stdio"
          ? connectedMcp?.tools.map((t) => t.name) ?? []
          : entry.capabilities;
      return {
        id: entry.id,
        name: entry.name,
        kind: entry.kind,
        enabled,
        connected: entry.kind === "mcp-stdio" ? Boolean(connectedMcp) : enabled,
        tools,
        error: this.errors.get(entry.id),
      };
    });
  }

  listMcpTools(): Array<{
    pluginId: string;
    name: string;
    description?: string;
    inputSchema: Record<string, unknown>;
  }> {
    const out: Array<{
      pluginId: string;
      name: string;
      description?: string;
      inputSchema: Record<string, unknown>;
    }> = [];
    for (const [pluginId, server] of this.servers) {
      for (const t of server.tools) {
        out.push({ pluginId, ...t });
      }
    }
    return out;
  }

  async callTool(
    pluginId: string,
    toolName: string,
    args: Record<string, unknown>,
    options?: { approved?: boolean; timeoutMs?: number },
  ): Promise<string> {
    if (this.requiresApproval(pluginId, toolName) && options?.approved !== true) {
      throw new Error(`MCP tool "${pluginId}.${toolName}" requires explicit user approval.`);
    }
    const srv = this.servers.get(pluginId);
    if (!srv) {
      throw new Error(`MCP plugin "${pluginId}" is not connected.`);
    }
    const callTimeoutMs =
      typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : Math.max(MCP_OP_TIMEOUT_MS, this.defaultTimeoutMs);
    const result = await withTimeout(
      srv.client.callTool({ name: toolName, arguments: args }),
      callTimeoutMs,
      `MCP tool "${toolName}" timed out`,
    );
    const parts = Array.isArray(result.content) ? result.content : [];
    const text = parts
      .map((p) => (typeof p === "object" && p && "text" in p ? String((p as { text?: unknown }).text ?? "") : ""))
      .filter(Boolean)
      .join("\n");
    if ((result as { isError?: boolean }).isError) {
      throw new Error(text || `MCP tool "${toolName}" returned an error.`);
    }
    const rawOut = text || JSON.stringify(result);
    return rawOut.length > 32_768 ? rawOut.slice(0, 32_768) + "… [truncated]" : rawOut;
  }

  private async closeActiveServers(): Promise<void> {
    const closeOps: Promise<void>[] = [];
    for (const srv of this.servers.values()) {
      closeOps.push(withTimeout(srv.transport.close(), 2000, "close timeout").catch(() => {}));
    }
    this.servers.clear();
    await Promise.all(closeOps);
  }

  async closeAll(): Promise<void> {
    this.sessionGen += 1;
    await this.closeActiveServers();
    await this.initLock;
    await this.closeActiveServers();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.closeAll();
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function resolveAppRoot(): string | null {
  const candidates = [
    process.resourcesPath ? join(process.resourcesPath, "app.asar.unpacked") : "",
    resolve(__dirname, "..", "..", "..", "app.asar.unpacked"),
    resolve(__dirname, "..", ".."),
    resolve(__dirname, "..", "..", ".."),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(join(c, "node_modules", "@modelcontextprotocol", "server-filesystem", "dist", "index.js"))) {
      return c;
    }
  }
  return null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error(msg)), ms);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolvePromise(val);
      },
      (err) => {
        clearTimeout(timer);
        rejectPromise(err);
      },
    );
  });
}
