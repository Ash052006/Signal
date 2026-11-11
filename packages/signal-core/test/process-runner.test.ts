import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createNodeProcessRunner, nodeProcessRunner } from "../src/process-runner.js";

const node = process.execPath;

describe("nodeProcessRunner", () => {
  it("captures stdout and the exit code", async () => {
    const result = await nodeProcessRunner({
      command: node,
      args: ["-e", "console.log('hello'); process.exit(3)"],
      timeoutMs: 5_000
    });
    expect(result.exitCode).toBe(3);
    expect(result.stdout).toContain("hello");
    expect(result.timedOut).toBe(false);
  });

  it("captures stderr", async () => {
    const result = await nodeProcessRunner({
      command: node,
      args: ["-e", "console.error('bad'); process.exit(1)"],
      timeoutMs: 5_000
    });
    expect(result.stderr).toContain("bad");
  });

  it("passes arguments without a shell", async () => {
    const result = await nodeProcessRunner({
      command: node,
      args: ["-e", "console.log(process.argv[1])", "alpha"],
      timeoutMs: 5_000
    });
    expect(result.stdout.trim()).toBe("alpha");
  });

  it("kills a command that exceeds its timeout", async () => {
    const result = await nodeProcessRunner({
      command: node,
      args: ["-e", "setTimeout(() => {}, 10000)"],
      timeoutMs: 100
    });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
  });

  it.skipIf(process.platform === "win32")(
    "kills a spawned grandchild when the direct child times out",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "signal-process-group-"));
      const pidFile = join(directory, "grandchild.pid");
      const script = join(directory, "spawn-grandchild.cjs");
      await writeFile(
        script,
        `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
  stdio: "ignore"
});
writeFileSync(process.argv[2], String(child.pid));
setTimeout(() => {}, 60000);
`,
        "utf8"
      );

      try {
        const result = await nodeProcessRunner({
          command: process.execPath,
          args: [script, pidFile],
          timeoutMs: 300
        });
        expect(result.timedOut).toBe(true);
        expect(result.exitCode).toBeNull();

        const pid = Number((await readFile(pidFile, "utf8")).trim());
        expect(Number.isInteger(pid)).toBe(true);

        const alive = (): boolean => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        };

        for (let attempt = 0; attempt < 40 && alive(); attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(alive()).toBe(false);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  );

  it("rejects an unknown executable", async () => {
    await expect(
      nodeProcessRunner({ command: "signal-command-that-does-not-exist-12345", args: [] })
    ).rejects.toThrow(/Failed to start/);
  });

  it("truncates output at the configured limit", async () => {
    const runner = createNodeProcessRunner({ maxOutputChars: 10 });
    const result = await runner({
      command: node,
      args: ["-e", "process.stdout.write('x'.repeat(200))"],
      timeoutMs: 5_000
    });
    expect(result.stdout.length).toBe(10);
  });
});