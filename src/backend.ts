import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ServerConfig, ToolEntry } from './types.js';

interface BackendState {
  config: ServerConfig;
  client: Client | null;
  transport: StdioClientTransport | null;
  tools: ToolEntry[];
  lastUsed: number;
  connecting: Promise<void> | null;
}

export class BackendManager {
  private backends = new Map<string, BackendState>();
  private idleTimeoutMs: number;
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  constructor(servers: Record<string, ServerConfig>, idleTimeoutMs: number) {
    this.idleTimeoutMs = idleTimeoutMs;

    for (const [name, config] of Object.entries(servers)) {
      this.backends.set(name, {
        config,
        client: null,
        transport: null,
        tools: [],
        lastUsed: 0,
        connecting: null,
      });
    }

    // Check for idle backends every 60s
    this.idleTimer = setInterval(() => this.reapIdle(), 60_000);
  }

  /** Connect to a backend and discover its tools */
  private async connect(name: string, state: BackendState): Promise<void> {
    if (state.client) return;

    // Prevent concurrent connects
    if (state.connecting) {
      await state.connecting;
      return;
    }

    state.connecting = (async () => {
      try {
        const transport = new StdioClientTransport({
          command: state.config.command,
          args: state.config.args,
          env: { ...process.env, ...state.config.env } as Record<string, string>,
        });

        const client = new Client(
          { name: `mcp-gate/${name}`, version: '0.1.0' },
          { capabilities: {} },
        );

        await client.connect(transport);

        // Discover tools
        const result = await client.listTools();
        state.tools = (result.tools || []).map(t => ({
          server: name,
          name: t.name,
          description: t.description || '',
          inputSchema: (t.inputSchema || { type: 'object', properties: {} }) as Record<string, unknown>,
        }));

        state.client = client;
        state.transport = transport;
        state.lastUsed = Date.now();

        process.stderr.write(`[mcp-gate] Connected to ${name} (${state.tools.length} tools)\n`);
      } catch (err) {
        process.stderr.write(`[mcp-gate] Failed to connect to ${name}: ${err}\n`);
        throw err;
      } finally {
        state.connecting = null;
      }
    })();

    await state.connecting;
  }

  /** Disconnect a backend */
  private async disconnect(name: string, state: BackendState): Promise<void> {
    if (!state.client) return;
    try {
      await state.transport?.close();
    } catch {
      // ignore cleanup errors
    }
    state.client = null;
    state.transport = null;
    process.stderr.write(`[mcp-gate] Disconnected ${name} (idle)\n`);
  }

  /** Kill idle backends */
  private async reapIdle(): Promise<void> {
    const now = Date.now();
    for (const [name, state] of this.backends) {
      if (state.client && now - state.lastUsed > this.idleTimeoutMs) {
        await this.disconnect(name, state);
      }
    }
  }

  /** Get the registry — tool names + descriptions from all backends.
   *  Connects to backends that haven't been discovered yet. */
  async discoverAll(): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const [name, state] of this.backends) {
      if (state.tools.length === 0) {
        pending.push(this.connect(name, state).catch(() => {}));
      }
    }
    await Promise.all(pending);
  }

  /** Get the lightweight registry (names + descriptions only) */
  getRegistry(): Array<{ server: string; tool: string; description: string }> {
    const registry: Array<{ server: string; tool: string; description: string }> = [];
    for (const [, state] of this.backends) {
      for (const t of state.tools) {
        registry.push({ server: t.server, tool: t.name, description: t.description });
      }
    }
    return registry;
  }

  /** Find a tool entry by name (returns first match) */
  findTool(toolName: string): ToolEntry | undefined {
    for (const [, state] of this.backends) {
      const found = state.tools.find(t => t.name === toolName);
      if (found) return found;
    }
    return undefined;
  }

  /** Get full schema for a specific tool */
  getToolSchema(toolName: string): { server: string; name: string; description: string; inputSchema: Record<string, unknown> } | undefined {
    const tool = this.findTool(toolName);
    if (!tool) return undefined;
    return {
      server: tool.server,
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    };
  }

  /** Call a tool on a backend — reconnects if needed */
  async callTool(toolName: string, args: Record<string, unknown>): Promise<unknown> {
    const tool = this.findTool(toolName);
    if (!tool) {
      throw new Error(`Tool "${toolName}" not found in any backend`);
    }

    const state = this.backends.get(tool.server)!;

    // Reconnect if backend was reaped
    if (!state.client) {
      await this.connect(tool.server, state);
    }

    state.lastUsed = Date.now();

    const result = await state.client!.callTool({ name: toolName, arguments: args });
    return result;
  }

  /** Clean shutdown */
  async shutdown(): Promise<void> {
    if (this.idleTimer) clearInterval(this.idleTimer);
    for (const [name, state] of this.backends) {
      await this.disconnect(name, state);
    }
  }
}
