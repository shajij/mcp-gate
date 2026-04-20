#!/usr/bin/env node

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { BackendManager } from './backend.js';
import type { GateConfig } from './types.js';

// Load config
const configPath = process.argv[2] || resolve(process.cwd(), 'gate.config.json');
const config: GateConfig = JSON.parse(readFileSync(configPath, 'utf-8'));

const backends = new BackendManager(config.servers, config.idleTimeoutMs);

// Create the MCP server
const server = new Server(
  { name: 'mcp-gate', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

// ── tools/list — expose our 3 meta-tools ──
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'gate_list_tools',
      description:
        'List all available tools across all backend MCP servers. Returns tool names, which server they belong to, and a brief description. Use this first to discover what tools are available.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          filter: {
            type: 'string',
            description: 'Optional keyword to filter tools by name or description',
          },
        },
      },
    },
    {
      name: 'gate_get_schema',
      description:
        'Get the full parameter schema for a specific tool. Call this before calling gate_call_tool so you know the exact parameters required.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          tool_name: {
            type: 'string',
            description: 'The exact tool name from gate_list_tools',
          },
        },
        required: ['tool_name'],
      },
    },
    {
      name: 'gate_call_tool',
      description:
        'Execute a tool on its backend MCP server. The backend server will be started automatically if not already running, and will shut down after being idle.',
      inputSchema: {
        type: 'object' as const,
        properties: {
          tool_name: {
            type: 'string',
            description: 'The exact tool name to call',
          },
          arguments: {
            type: 'object',
            description: 'The arguments to pass to the tool (must match the schema from gate_get_schema)',
            additionalProperties: true,
          },
        },
        required: ['tool_name'],
      },
    },
  ],
}));

// ── tools/call — handle the 3 meta-tools ──
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  switch (name) {
    case 'gate_list_tools': {
      const filter = (args?.filter as string | undefined)?.toLowerCase();
      const registry = backends.getRegistry();
      const filtered = filter
        ? registry.filter(
            (t) =>
              t.tool.toLowerCase().includes(filter) ||
              t.description.toLowerCase().includes(filter) ||
              t.server.toLowerCase().includes(filter),
          )
        : registry;

      if (filtered.length === 0) {
        return {
          content: [
            {
              type: 'text' as const,
              text: filter
                ? `No tools found matching "${filter}". Try gate_list_tools without a filter to see all available tools.`
                : 'No tools discovered. Backend servers may not be reachable.',
            },
          ],
        };
      }

      // Group by server for readability
      const grouped: Record<string, Array<{ tool: string; description: string }>> = {};
      for (const t of filtered) {
        (grouped[t.server] ??= []).push({ tool: t.tool, description: t.description });
      }

      let output = `Found ${filtered.length} tools across ${Object.keys(grouped).length} servers:\n\n`;
      for (const [srv, tools] of Object.entries(grouped)) {
        output += `[${srv}]\n`;
        for (const t of tools) {
          output += `  ${t.tool} — ${t.description}\n`;
        }
        output += '\n';
      }
      output += 'Use gate_get_schema(tool_name) to get full parameter details before calling a tool.';

      return { content: [{ type: 'text' as const, text: output }] };
    }

    case 'gate_get_schema': {
      const toolName = args?.tool_name as string;
      if (!toolName) {
        return {
          content: [{ type: 'text' as const, text: 'Error: tool_name is required' }],
          isError: true,
        };
      }

      const schema = backends.getToolSchema(toolName);
      if (!schema) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Tool "${toolName}" not found. Use gate_list_tools to see available tools.`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(schema, null, 2),
          },
        ],
      };
    }

    case 'gate_call_tool': {
      const toolName = args?.tool_name as string;
      if (!toolName) {
        return {
          content: [{ type: 'text' as const, text: 'Error: tool_name is required' }],
          isError: true,
        };
      }

      try {
        const result = await backends.callTool(
          toolName,
          (args?.arguments as Record<string, unknown>) ?? {},
        );
        return result as { content: Array<{ type: string; text: string }> };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Error calling ${toolName}: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    }

    default:
      return {
        content: [{ type: 'text' as const, text: `Unknown tool: ${name}` }],
        isError: true,
      };
  }
});

// ── Start ──
async function main() {
  process.stderr.write(`[mcp-gate] Starting with ${Object.keys(config.servers).length} backend servers\n`);
  process.stderr.write(`[mcp-gate] Idle timeout: ${config.idleTimeoutMs / 1000}s\n`);

  // Discover all tools at startup (pre-warm)
  process.stderr.write('[mcp-gate] Discovering tools from all backends...\n');
  await backends.discoverAll();

  const registry = backends.getRegistry();
  process.stderr.write(`[mcp-gate] Ready — ${registry.length} tools discovered\n`);

  // Serve over stdio
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Graceful shutdown
  process.on('SIGINT', async () => {
    await backends.shutdown();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    await backends.shutdown();
    process.exit(0);
  });
}

main().catch((err) => {
  process.stderr.write(`[mcp-gate] Fatal: ${err}\n`);
  process.exit(1);
});
