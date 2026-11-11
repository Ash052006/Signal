import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bundle = new URL("../packages/signal-mcp/dist/server.mjs", import.meta.url);
const dir = await mkdtemp(join(tmpdir(), "signal-bundle-"));

try {
  const serverFile = join(dir, "server.mjs");
  await copyFile(bundle, serverFile);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["server.mjs"],
    cwd: dir,
    stderr: "inherit"
  });
  const client = new Client({ name: "signal-smoke", version: "1.0.0" });

  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    const expected = [
      "signal_ping",
      "signal_triage_failures",
      "signal_check_tampering",
      "signal_quarantine",
      "signal_history",
      "signal_report"
    ];
    const names = tools.map((tool) => tool.name);
    for (const name of expected) {
      if (!names.includes(name)) {
        throw new Error(`Missing tool ${name}. Got: ${names.join(", ")}`);
      }
    }

    const response = await client.callTool({ name: "signal_ping", arguments: {} });
    const content = response.content;
    const text = content[0]?.text ?? "";
    if (!text.includes("pong") || !text.includes("node:")) {
      throw new Error(`Unexpected signal_ping response: ${text}`);
    }

    console.log("Bundle runs from a directory with no node_modules.");
    console.log(`Tools (${tools.length}): ${names.join(", ")}`);
    console.log("--- signal_ping ---");
    console.log(text);
  } finally {
    await client.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}