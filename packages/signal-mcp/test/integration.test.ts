import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const serverPath = resolve(repoRoot, "packages/signal-mcp/dist/server.mjs");
const tempDirs: string[] = [];

function git(args: string[], cwd: string): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

async function tempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(directory);
  return directory;
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as Array<{ type: string; text?: string }> | undefined;
  return content?.[0]?.text ?? "";
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Expected an object, received ${JSON.stringify(value)}`);
  }
  return value as Record<string, unknown>;
}

const fakeVitest = `
const { readFileSync, writeFileSync } = require("node:fs");

let counter = 0;
try {
  counter = Number(readFileSync(".fake-counter", "utf8")) || 0;
} catch {}
writeFileSync(".fake-counter", String(counter + 1));

const failed = counter % 2 === 0;
const assertion = {
  fullName: "x",
  title: "x",
  ancestorTitles: [],
  status: failed ? "failed" : "passed",
  failureMessages: failed ? ["Error: boom\\n    at fake-vitest.cjs:1"] : []
};
console.log(JSON.stringify({ testResults: [{ name: "fake.test.ts", assertionResults: [assertion] }] }));
process.exitCode = failed ? 1 : 0;
`;

describe("signal MCP server over stdio", () => {
  let client: Client;
  let triageDir: string;
  let triageResults: unknown[];
  let gitDir: string;

  beforeAll(async () => {
    execFileSync("npm", ["run", "build", "--workspace", "@signal/mcp"], {
      cwd: repoRoot,
      stdio: "pipe",
      timeout: 60_000
    });

    triageDir = await tempDir("signal-stdio-triage-");
    await writeFile(join(triageDir, "fake-vitest.cjs"), fakeVitest, "utf8");

    gitDir = await tempDir("signal-stdio-git-");
    await mkdir(join(gitDir, "src"), { recursive: true });
    await writeFile(join(gitDir, "src", "legacy.test.ts"), "test('x', () => {});\n", "utf8");
    git(["init", "-q"], gitDir);
    git(["config", "user.email", "signal@example.com"], gitDir);
    git(["config", "user.name", "Signal"], gitDir);
    git(["add", "-A"], gitDir);
    git(["commit", "-qm", "base"], gitDir);
    git(["tag", "base-ref"], gitDir);
    await rm(join(gitDir, "src", "legacy.test.ts"));
    git(["add", "-A"], gitDir);
    git(["commit", "-qm", "head"], gitDir);
    git(["tag", "head-ref"], gitDir);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverPath],
      cwd: repoRoot,
      stderr: "inherit"
    });
    client = new Client({ name: "signal-integration", version: "1.0.0" });
    await client.connect(transport);

    const triage = await client.callTool({
      name: "signal_triage_failures",
      arguments: {
        testCommand: `"${process.execPath}" "${join(triageDir, "fake-vitest.cjs")}"`,
        failingTests: ["x"],
        reruns: 2,
        cwd: triageDir,
        timeoutMs: 10_000
      }
    });
    expect(triage.isError).toBeFalsy();
    triageResults = record(triage.structuredContent).results as unknown[];
  }, 120_000);

  afterAll(async () => {
    await client?.close();
    await Promise.all(
      tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
    );
  });

  it("lists all six tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      "signal_ping",
      "signal_triage_failures",
      "signal_check_tampering",
      "signal_quarantine",
      "signal_history",
      "signal_report"
    ]);
  });

  it("answers signal_ping", async () => {
    const response = await client.callTool({ name: "signal_ping", arguments: {} });
    expect(response.isError).toBeFalsy();
    expect(textOf(response)).toContain("pong");
    expect(textOf(response)).toContain(process.version);
  });

  it("triages a failing test and records history", async () => {
    const [first] = triageResults as Array<Record<string, unknown>>;
    expect(first?.class).toBe("FLAKY");
    expect(first?.rIso).toBe(0.5);
    expect(first?.rSuite).toBe(0.5);

    const history = JSON.parse(
      await readFile(join(triageDir, ".signal", "history.json"), "utf8")
    ) as { runs: Array<{ results: Array<{ test: string; class: string }> }> };
    expect(history.runs).toHaveLength(1);
    expect(history.runs[0]?.results).toEqual([{ test: "x", class: "FLAKY" }]);
  });

  it("reads per-test history and flake rate", async () => {
    const response = await client.callTool({
      name: "signal_history",
      arguments: { cwd: triageDir }
    });
    expect(response.isError).toBeFalsy();
    const data = record(response.structuredContent);
    expect(data.totalRuns).toBe(1);
    const tests = data.tests as Array<Record<string, unknown>>;
    expect(tests[0]).toMatchObject({
      test: "x",
      runs: 1,
      flakyRuns: 1,
      flakeRate: 1,
      lastClass: "FLAKY"
    });
  });

  it("writes .signal/quarantine.json with test, class, evidence, and timestamp", async () => {
    const response = await client.callTool({
      name: "signal_quarantine",
      arguments: { results: triageResults, cwd: triageDir }
    });
    expect(response.isError).toBeFalsy();

    const file = JSON.parse(
      await readFile(join(triageDir, ".signal", "quarantine.json"), "utf8")
    ) as {
      entries: Array<{ test: string; class: string; evidence: string[]; timestamp: string }>;
    };
    expect(file.entries).toHaveLength(1);
    expect(file.entries[0]?.test).toBe("x");
    expect(file.entries[0]?.class).toBe("FLAKY");
    expect(file.entries[0]?.evidence).toEqual(["Error: boom"]);
    expect(Number.isNaN(Date.parse(file.entries[0]?.timestamp ?? ""))).toBe(false);
  });

  it("builds a mixed report without quarantine", async () => {
    const response = await client.callTool({
      name: "signal_report",
      arguments: { triage: { results: triageResults }, tampering: { findings: [] } }
    });
    expect(response.isError).toBeFalsy();
    const data = record(response.structuredContent);
    expect(data.result).toBe("mixed");
    const body = String(data.body);
    for (const section of [
      "## What was tested",
      "## What happened",
      "## What is unverified",
      "## Quarantined tests"
    ]) {
      expect(body).toContain(section);
    }
  });

  it("reads the quarantine file and returns pass", async () => {
    const response = await client.callTool({
      name: "signal_report",
      arguments: {
        triage: { results: triageResults },
        tampering: { findings: [] },
        cwd: triageDir
      }
    });
    expect(response.isError).toBeFalsy();
    const data = record(response.structuredContent);
    expect(data.result).toBe("pass");
    expect(String(data.body)).toContain("`x` (FLAKY)");
  });

  it("fails a report with a REAL failure and HIGH tampering", async () => {
    const response = await client.callTool({
      name: "signal_report",
      arguments: {
        triage: {
          results: [
            {
              name: "real",
              class: "REAL",
              rIso: 1,
              rSuite: 1,
              runs: { iso: 5, suite: 5, total: 10 },
              errorSignatures: ["Error: real"],
              totalSeconds: 1
            },
            {
              name: "unrepro",
              class: "UNREPRODUCIBLE",
              rIso: 0,
              rSuite: 0,
              runs: { iso: 5, suite: 5, total: 10 },
              errorSignatures: [],
              totalSeconds: 1,
              upperBound95: 0.6
            }
          ]
        },
        tampering: {
          findings: [
            {
              severity: "HIGH",
              rule: "deleted-test",
              file: "src/a.test.ts",
              line: 3,
              evidence: "removed"
            }
          ]
        }
      }
    });
    expect(response.isError).toBeFalsy();
    const data = record(response.structuredContent);
    expect(data.result).toBe("fail");
    expect(String(data.body)).toContain("upperBound95 = 0.6");
    expect(String(data.body)).toContain("What is unverified");
  });

  it("refuses signal_report without triage and tampering", async () => {
    const response = await client.callTool({ name: "signal_report", arguments: {} });
    expect(response.isError).toBe(true);
    const data = record(response.structuredContent);
    expect(record(data.error)).toMatchObject({ code: "MISSING_INPUT" });
    expect(textOf(response)).toContain("signal_report requires both");
  });

  it("refuses signal_report with only triage", async () => {
    const response = await client.callTool({
      name: "signal_report",
      arguments: { triage: { results: triageResults } }
    });
    expect(response.isError).toBe(true);
    const data = record(response.structuredContent);
    expect(record(data.error)).toMatchObject({ code: "MISSING_INPUT" });
  });

  it("detects a deleted test file through git", async () => {
    const response = await client.callTool({
      name: "signal_check_tampering",
      arguments: { baseRef: "base-ref", headRef: "head-ref", cwd: gitDir }
    });
    expect(response.isError).toBeFalsy();
    const findings = record(response.structuredContent).findings as Array<Record<string, unknown>>;
    expect(findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "deleted-test-file", severity: "HIGH" })
      ])
    );
  });

  it("returns a structured git error for an unknown ref", async () => {
    const response = await client.callTool({
      name: "signal_check_tampering",
      arguments: { baseRef: "does-not-exist", headRef: "head-ref", cwd: gitDir }
    });
    expect(response.isError).toBe(true);
    const data = record(response.structuredContent);
    expect(record(data.error)).toMatchObject({ code: "GIT_ERROR" });
  });

  it("evicts a test from quarantine when it becomes REAL", async () => {
    const response = await client.callTool({
      name: "signal_quarantine",
      arguments: {
        cwd: triageDir,
        results: [
          {
            name: "x",
            class: "REAL",
            rIso: 1,
            rSuite: 1,
            runs: { iso: 2, suite: 2, total: 4 },
            errorSignatures: ["Error: real"],
            totalSeconds: 1
          }
        ]
      }
    });
    expect(response.isError).toBeFalsy();
    const file = JSON.parse(
      await readFile(join(triageDir, ".signal", "quarantine.json"), "utf8")
    ) as { entries: unknown[] };
    expect(file.entries).toEqual([]);
  });

  it("returns structured errors when .signal JSON files contain null", async () => {
    const nullDir = await tempDir("signal-stdio-null-");
    await mkdir(join(nullDir, ".signal"), { recursive: true });
    await writeFile(join(nullDir, ".signal", "history.json"), "null\n", "utf8");
    await writeFile(join(nullDir, ".signal", "quarantine.json"), "null\n", "utf8");

    const hist = await client.callTool({
      name: "signal_history",
      arguments: { cwd: nullDir }
    });
    expect(hist.isError).toBe(true);
    expect(record(record(hist.structuredContent).error)).toMatchObject({ code: "HISTORY_ERROR" });

    const quar = await client.callTool({
      name: "signal_quarantine",
      arguments: {
        cwd: nullDir,
        results: [
          {
            name: "x",
            class: "FLAKY",
            rIso: 0.5,
            rSuite: 0.5,
            runs: { iso: 2, suite: 2, total: 4 },
            errorSignatures: [],
            totalSeconds: 1
          }
        ]
      }
    });
    expect(quar.isError).toBe(true);
    expect(record(record(quar.structuredContent).error)).toMatchObject({ code: "QUARANTINE_ERROR" });
  });
});