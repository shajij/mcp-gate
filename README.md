# mcp-gate

Lazy-loading MCP gateway. Registers three meta-tools in your agent's context instead of the full tool schemas of every backend you've wired up.

## Why

Every MCP server you connect to an agent registers its full tool schemas into the context window at session start. Ten servers with 15 tools each = 150 tool schemas, often thousands of tokens before the agent has done anything.

`mcp-gate` sits between the agent and your backends, exposes three meta-tools (`gate_list_tools`, `gate_get_schema`, `gate_call_tool`), and only spawns a backend the first time a tool on it is called. Idle backends shut themselves down after a configurable timeout.

## Install

```
git clone <this-repo>
cd mcp-gate
npm install
npm run build
```

The built entry point is `dist/index.js`.

## Configure

Copy the example and edit:

```
cp gate.config.example.json gate.config.json
```

`gate.config.json` schema:

```json
{
  "idleTimeoutMs": 600000,
  "servers": {
    "<name>": {
      "command": "<executable>",
      "args": ["<arg1>", "..."],
      "env": { "KEY": "value" }
    }
  }
}
```

- `idleTimeoutMs` — backend shuts down after this many ms without traffic.
- `servers` — any MCP server you'd normally wire directly into your agent. Commands are spawned on demand.

## Wire into your MCP client

Point your MCP-aware tool at the built gateway. Example config entry:

```json
{
  "mcpServers": {
    "gate": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-gate/dist/index.js", "/absolute/path/to/gate.config.json"]
    }
  }
}
```

The agent sees three tools (`gate_list_tools`, `gate_get_schema`, `gate_call_tool`). All of your real backends hide behind them until used.

## Meta-tools

| Tool | Purpose |
| --- | --- |
| `gate_list_tools` | Enumerate tools across all backends (optional keyword filter). Backends are not spawned — the list is served from cache. |
| `gate_get_schema` | Fetch the full input schema for a named tool. Spawns the owning backend if needed. |
| `gate_call_tool` | Execute a tool. Spawns the backend on first call; reuses the running process for subsequent calls. |

## How lazy spawn works

- On startup, `mcp-gate` loads the config but does not spawn any backends.
- The first `gate_list_tools` / `gate_get_schema` / `gate_call_tool` that needs a backend triggers a spawn, runs the MCP `initialize` handshake, and caches the connection.
- Each request resets an idle timer per backend. When the timer expires, the backend is shut down cleanly.
- A tool list cache is kept so `gate_list_tools` stays fast between spawns.

## Some caveats

- Backends that require framework-level namespace injection (where the host MCP client rewrites tool references before the model runs) can't be wrapped — they need a direct MCP connection. Keep those out of `gate.config.json`.
- Tool-name collisions across backends aren't handled automatically; give colliding backends prefixed names in your config.
- Current transport is stdio only.

## License

MIT
