import { copyFile, mkdir } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "packages/signal-mcp/dist/server.mjs");
const destination = resolve(root, "demo-repo/tools/signal/server.mjs");

await mkdir(dirname(destination), { recursive: true });
await copyFile(source, destination);
console.log(
  `Copied ${relative(root, source)} -> ${relative(root, destination)}`
);