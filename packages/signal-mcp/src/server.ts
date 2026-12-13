import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { SIGNAL_VERSION, buildPingInfo } from "@signal/core/ping";
import type { ProcessRunner } from "@signal/core";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  historyInput,
  quarantineInput,
  reportInput,
  tamperingInput,
  triageInput
} from "./schemas.js";
import { ToolError, createHandlers } from "./tools.js";
import type { HandlerResult } from "./tools.js";

export interface ServerOptions {
  runner?: ProcessRunner;
  now?: () => Date;
}

function ok(result: HandlerResult): CallToolResult {
  return {
    content: [{ type: "text", text: result.text }],
    structuredContent: result.data
  };
}

function fail(code: string, message: string, details?: unknown): CallToolResult {
  const error = { code, message, ...(details !== undefined ? { details } : {}) };
  return {
    isError: true,
    content: [{ type: "text", text: `Signal error [${code}]: ${message}` }],
    structuredContent: { ok: false, error }
  };
}

async function run(action: () => Promise<HandlerResult> | HandlerResult): Promise<CallToolResult> {
  try {
    return ok(await action());
  } catch (error) {
    if (error instanceof ToolError) {
      return fail(error.code, error.message, error.details);
    }
    return fail("INTERNAL_ERROR", error instanceof Error ? error.message : String(error));
  }
}

/** Build the stdio MCP server. */
export function createServer(options: ServerOptions = {}): McpServer {
  const server = new McpServer({ name: "signal", version: SIGNAL_VERSION });
  const handlers = createHandlers({
    ...(options.runner ? { runner: options.runner } : {}),
    ...(options.now ? { now: options.now } : {})
  });

  server.registerTool(
    "signal_ping",
    {
      title: "Signal ping",
      description:
        "Return pong together with the Signal server version and the Node.js version running the server.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async () => {
      const info = buildPingInfo(SIGNAL_VERSION, process.version);
      return {
        content: [
          {
            type: "text" as const,
            text: `pong\nserver: ${info.serverVersion}\nnode: ${info.nodeVersion}`
          }
        ],
        structuredContent: { ...info }
      };
    }
  );

  server.registerTool(
    "signal_triage_failures",
    {
      title: "Triage failing tests",
      description:
        "Run each failing test in isolation and the shuffled suite, then classify every failure as REAL, FLAKY, ORDER_DEPENDENT, UNREPRODUCIBLE, or INCONCLUSIVE. Appends the run to .signal/history.json.",
      inputSchema: triageInput,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    async (args) => run(() => handlers.triage(args))
  );

  server.registerTool(
    "signal_check_tampering",
    {
      title: "Check test tampering",
      description:
        "Compare a git merge base with the working tree (or a head ref) and report disabled or deleted tests, weakened assertions, fewer expects, increased timeouts, added retries, swallowed expects, test-environment branches, and snapshot changes.",
      inputSchema: tamperingInput,
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async (args) => run(() => handlers.tampering(args))
  );

  server.registerTool(
    "signal_quarantine",
    {
      title: "Quarantine non-real failures",
      description:
        "Write .signal/quarantine.json entries for every non-REAL triage result, recording test, class, evidence, and timestamp. REAL failures are skipped.",
      inputSchema: quarantineInput,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    async (args) => run(() => handlers.quarantine(args))
  );

  server.registerTool(
    "signal_history",
    {
      title: "Read test history",
      description:
        "Read .signal/history.json and return per-test run counts, flake counts, and flake rates.",
      inputSchema: historyInput,
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async (args) => run(() => handlers.history(args))
  );

  server.registerTool(
    "signal_report",
    {
      title: "Build Signal report",
      description:
        "Build a pass/fail/mixed report from triage and tampering results. Requires both inputs. Fails on any remaining REAL failure or HIGH tampering; mixed on non-real failures or MEDIUM tampering.",
      inputSchema: reportInput,
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async (args) => run(() => handlers.report(args))
  );

  return server;
}

async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const modulePath = fileURLToPath(import.meta.url);
  if (resolve(entry) === modulePath) return true;
  try {
    return realpathSync(entry) === realpathSync(modulePath);
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    process.stderr.write(`Signal failed to start: ${message}\n`);
    process.exitCode = 1;
  });
}