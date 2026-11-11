import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = resolve(root, "packages/signal-mcp/dist/server.mjs");
const iterations = Number(process.env.BENCH_ITERATIONS ?? 20);

if (!Number.isInteger(iterations) || iterations < 1) {
  throw new Error("BENCH_ITERATIONS must be a positive integer");
}

try {
  await access(server);
} catch {
  throw new Error("Missing dist/server.mjs. Run `npm run build` first.");
}

const samples = [];

for (let index = 0; index < iterations; index += 1) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [server],
    cwd: root,
    stderr: "ignore"
  });
  const client = new Client({ name: "signal-bench", version: "1.0.0" });
  const started = performance.now();
  await client.connect(transport);
  const response = await client.callTool({ name: "signal_ping", arguments: {} });
  const elapsed = performance.now() - started;
  if (response.isError) throw new Error("signal_ping returned an error");
  await client.close();
  samples.push(elapsed);
}

samples.sort((a, b) => a - b);
const at = (quantile) => samples[Math.min(samples.length - 1, Math.floor(samples.length * quantile))];
const mean = samples.reduce((total, value) => total + value, 0) / samples.length;

console.log(`signal_ping: ${iterations} cold starts (spawn + connect + call)`);
console.log(`min  ${samples[0]?.toFixed(1)} ms`);
console.log(`p50  ${at(0.5)?.toFixed(1)} ms`);
console.log(`p95  ${at(0.95)?.toFixed(1)} ms`);
console.log(`mean ${mean.toFixed(1)} ms`);