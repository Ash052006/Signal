import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { SIGNAL_VERSION } from "@signal/core/ping";
import { createServer } from "../src/server.js";

async function connect() {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer();
  const client = new Client({ name: "signal-test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { server, client };
}

describe("signal MCP server", () => {
  it("exposes the Signal tools", async () => {
    const { server, client } = await connect();
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual([
        "signal_ping",
        "signal_triage_failures",
        "signal_check_tampering",
        "signal_quarantine",
        "signal_history",
        "signal_report"
      ]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("returns pong with the server and Node versions", async () => {
    const { server, client } = await connect();
    try {
      const response = await client.callTool({ name: "signal_ping", arguments: {} });
      expect(response.isError).toBeFalsy();
      const content = response.content as Array<{ type: string; text?: string }>;
      expect(content[0]?.text).toContain("pong");
      expect(content[0]?.text).toContain(`server: ${SIGNAL_VERSION}`);
      expect(content[0]?.text).toContain(`node: ${process.version}`);
      expect(response.structuredContent).toEqual({
        message: "pong",
        serverVersion: SIGNAL_VERSION,
        nodeVersion: process.version
      });
    } finally {
      await client.close();
      await server.close();
    }
  });
});