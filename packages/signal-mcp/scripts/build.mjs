import { chmod } from "node:fs/promises";
import { build } from "esbuild";

const banner = `#!/usr/bin/env node
import { createRequire as __signalCreateRequire } from "node:module";
import { dirname as __signalDirname } from "node:path";
import { fileURLToPath as __signalFileURLToPath } from "node:url";
const __filename = __signalFileURLToPath(import.meta.url);
const __dirname = __signalDirname(__filename);
const require = __signalCreateRequire(import.meta.url);`;

await build({
  entryPoints: ["src/server.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outfile: "dist/server.mjs",
  banner: { js: banner },
  logLevel: "info"
});

await chmod("dist/server.mjs", 0o755);