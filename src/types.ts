export interface ServerConfig {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface GateConfig {
  idleTimeoutMs: number;
  servers: Record<string, ServerConfig>;
}

export interface ToolEntry {
  /** Which backend server owns this tool */
  server: string;
  /** Original tool name from the backend */
  name: string;
  /** One-line description */
  description: string;
  /** Full JSON Schema for parameters */
  inputSchema: Record<string, unknown>;
}
