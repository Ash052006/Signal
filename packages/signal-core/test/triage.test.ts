import { describe, expect, it } from "vitest";
import { escapeRegExp } from "../src/triage-command.js";
import { classifyFractions, triageFailures } from "../src/triage.js";
import type {
  ProcessRunner,
  ProcessRunInput,
  ProcessRunResult,
  TriageOptions
} from "../src/triage-types.js";

type Outcome = "passed" | "failed" | "skipped" | "pending" | "todo";

interface Plan {
  iso: Record<string, Outcome[]>;
  suite: Record<string, Outcome[]>;
  messages?: Record<string, string[]>;
  durationMs?: number;
}

interface FakeCall {
  input: ProcessRunInput;
  mode: "iso" | "suite";
  name?: string;
  index: number;
  seed?: number;
}

function result(stdout: string, exitCode: number, durationMs: number): ProcessRunResult {
  return {
    exitCode,
    signal: null,
    stdout,
    stderr: "",
    timedOut: false,
    durationMs
  };
}

function report(
  entries: Array<{ name: string; status: Outcome; messages?: string[] }>
): string {
  return JSON.stringify({
    testResults: [
      {
        name: "test.ts",
        assertionResults: entries.map((entry) => ({
          fullName: entry.name,
          title: entry.name,
          status: entry.status,
          failureMessages:
            entry.status === "failed"
              ? entry.messages ?? [`${entry.name} failed\n    at test.ts:1`]
              : []
        }))
      }
    ]
  });
}

function fakeRunner(plan: Plan): { runner: ProcessRunner; calls: FakeCall[] } {
  let suiteIndex = 0;
  const isoIndex = new Map<string, number>();
  const calls: FakeCall[] = [];
  const durationMs = plan.durationMs ?? 100;

  const runner: ProcessRunner = async (input) => {
    const args = input.args;

    if (args.includes("--sequence.shuffle")) {
      const index = suiteIndex;
      suiteIndex += 1;
      const seedArg = args.find((arg) => arg.startsWith("--sequence.seed="));
      const seed = seedArg ? Number(seedArg.slice("--sequence.seed=".length)) : undefined;
      const entries = Object.entries(plan.suite).map(([name, statuses]) => ({
        name,
        status: statuses[index] ?? "passed",
        messages: plan.messages?.[name]
      }));
      calls.push({ input, mode: "suite", index, ...(seed !== undefined ? { seed } : {}) });
      const failed = entries.some((entry) => entry.status === "failed");
      return result(report(entries), failed ? 1 : 0, durationMs);
    }

    const patternIndex = args.indexOf("--testNamePattern");
    const pattern = patternIndex === -1 ? "" : args[patternIndex + 1] ?? "";
    const name = Object.keys(plan.iso).find((item) => escapeRegExp(item) === pattern) ?? pattern;
    const index = isoIndex.get(name) ?? 0;
    isoIndex.set(name, index + 1);
    const status = plan.iso[name]?.[index] ?? "passed";
    calls.push({ input, mode: "iso", name, index });
    return result(
      report([{ name, status, messages: plan.messages?.[name] }]),
      status === "failed" ? 1 : 0,
      durationMs
    );
  };

  return { runner, calls };
}

function repeat(value: Outcome, count: number): Outcome[] {
  return Array.from({ length: count }, () => value);
}

function options(overrides: Partial<TriageOptions> = {}): TriageOptions {
  return {
    testCommand: "npx vitest",
    failingTests: ["x"],
    reruns: 5,
    timeoutMs: 5_000,
    ...overrides
  };
}

describe("classifyFractions", () => {
  it.each([
    [1, 1, "REAL"],
    [0, 0, "UNREPRODUCIBLE"],
    [0, 1, "ORDER_DEPENDENT"],
    [1, 0, "ORDER_DEPENDENT"],
    [0.4, 0, "FLAKY"],
    [0, 0.4, "FLAKY"],
    [0.5, 0.5, "FLAKY"],
    [1, 0.2, "FLAKY"]
  ] as const)("(%s, %s) -> %s", (rIso, rSuite, expected) => {
    expect(classifyFractions(rIso, rSuite)).toBe(expected);
  });
});

describe("triageFailures classifications", () => {
  it("classifies both fractions at 1 as REAL", async () => {
    const { runner } = fakeRunner({
      iso: { x: repeat("failed", 5) },
      suite: { x: repeat("failed", 5) }
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]).toMatchObject({
      name: "x",
      class: "REAL",
      rIso: 1,
      rSuite: 1,
      runs: { iso: 5, suite: 5, total: 10 },
      totalSeconds: 1
    });
    expect(response.results[0]?.upperBound95).toBeUndefined();
    expect(response.totalSeconds).toBe(1);
  });

  it("classifies both fractions at 0 as UNREPRODUCIBLE with the rule of three", async () => {
    const { runner } = fakeRunner({
      iso: { x: repeat("passed", 5) },
      suite: { x: repeat("passed", 5) }
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]).toMatchObject({
      class: "UNREPRODUCIBLE",
      rIso: 0,
      rSuite: 0,
      upperBound95: 0.3,
      errorSignatures: []
    });
  });

  it("classifies iso 0 / suite 1 as ORDER_DEPENDENT", async () => {
    const { runner } = fakeRunner({
      iso: { x: repeat("passed", 5) },
      suite: { x: repeat("failed", 5) }
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]?.class).toBe("ORDER_DEPENDENT");
    expect(response.results[0]?.upperBound95).toBeUndefined();
  });

  it("classifies iso 1 / suite 0 as ORDER_DEPENDENT", async () => {
    const { runner } = fakeRunner({
      iso: { x: repeat("failed", 5) },
      suite: { x: repeat("passed", 5) }
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]?.class).toBe("ORDER_DEPENDENT");
  });

  it("classifies a strictly intermediate iso fraction as FLAKY", async () => {
    const { runner } = fakeRunner({
      iso: { x: ["failed", "passed", "failed", "passed", "passed"] },
      suite: { x: repeat("passed", 5) }
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]).toMatchObject({
      class: "FLAKY",
      rIso: 0.4,
      rSuite: 0
    });
  });

  it("classifies a strictly intermediate suite fraction as FLAKY", async () => {
    const { runner } = fakeRunner({
      iso: { x: repeat("failed", 5) },
      suite: { x: ["failed", "passed", "failed", "passed", "passed"] }
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]).toMatchObject({
      class: "FLAKY",
      rIso: 1,
      rSuite: 0.4
    });
  });

  it("returns INCONCLUSIVE with no bound when every run is skipped", async () => {
    const { runner } = fakeRunner({
      iso: { x: repeat("skipped", 5) },
      suite: { x: repeat("skipped", 5) }
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]).toMatchObject({
      class: "INCONCLUSIVE",
      notRunCount: 10,
      executedRuns: 0
    });
    expect(response.results[0]?.upperBound95).toBeUndefined();
  });

  it("returns INCONCLUSIVE when only some runs are skipped", async () => {
    const { runner } = fakeRunner({
      iso: { x: ["skipped", "passed", "passed", "passed", "passed"] },
      suite: { x: repeat("passed", 5) }
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]).toMatchObject({
      class: "INCONCLUSIVE",
      notRunCount: 1,
      executedRuns: 9
    });
    expect(response.results[0]?.upperBound95).toBeUndefined();
  });

  it("deduplicates first-line error signatures across runs", async () => {
    const { runner } = fakeRunner({
      iso: { x: repeat("failed", 5) },
      suite: { x: repeat("failed", 5) },
      messages: {
        x: ["Error: same\n    at one", "Error: same\n    at two", "Error: other\n    at three"]
      }
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]?.errorSignatures).toEqual(["Error: same", "Error: other"]);
  });
});

describe("triageFailures runs", () => {
  it("builds isolation filters, shuffled seeds, and rerun counts", async () => {
    const { runner, calls } = fakeRunner({
      iso: { x: repeat("passed", 5) },
      suite: { x: repeat("passed", 5) }
    });
    await triageFailures(options(), { runner });

    const isoCalls = calls.filter((call) => call.mode === "iso");
    const suiteCalls = calls.filter((call) => call.mode === "suite");
    expect(isoCalls).toHaveLength(5);
    expect(suiteCalls).toHaveLength(5);

    for (const call of isoCalls) {
      expect(call.input.command).toBe("npx");
      expect(call.input.args.slice(0, 2)).toEqual(["vitest", "run"]);
      expect(call.input.args).toContain("--reporter=json");
      expect(call.input.args).toContain("--testNamePattern");
      expect(call.input.args).toContain(escapeRegExp("x"));
    }

    expect(suiteCalls.map((call) => call.seed)).toEqual([1000, 1001, 1002, 1003, 1004]);
    for (const call of suiteCalls) {
      expect(call.input.args).toContain("--sequence.shuffle");
      expect(call.input.args).toContain("--reporter=json");
    }
  });

  it("uses the space-separated Vitest fullName for the isolation filter", async () => {
    const runner: ProcessRunner = async (input) => {
      const index = input.args.indexOf("--testNamePattern");
      const pattern = index === -1 ? undefined : input.args[index + 1];
      if (pattern !== undefined && pattern !== "Cart starts empty") {
        throw new Error(`unexpected pattern "${pattern}"`);
      }
      return result(
        JSON.stringify({
          testResults: [
            {
              assertionResults: [
                { fullName: "Cart starts empty", title: "starts empty", status: "passed" }
              ]
            }
          ]
        }),
        0,
        5
      );
    };
    const response = await triageFailures(
      options({ failingTests: ["Cart > starts empty"], reruns: 1 }),
      { runner }
    );
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]?.name).toBe("Cart > starts empty");
  });

  it("trims surrounding whitespace from test names", async () => {
    const { runner } = fakeRunner({
      iso: { x: repeat("passed", 5) },
      suite: { x: repeat("passed", 5) }
    });
    const response = await triageFailures(options({ failingTests: [" x "] }), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]?.name).toBe("x");
  });

  it("deduplicates duplicate failingTests entries", async () => {
    const { runner, calls } = fakeRunner({
      iso: { x: repeat("passed", 2) },
      suite: { x: repeat("passed", 2) }
    });
    const response = await triageFailures(
      options({ failingTests: ["x", " x "], reruns: 2 }),
      { runner }
    );
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results).toHaveLength(1);
    expect(calls.filter((call) => call.mode === "iso")).toHaveLength(2);
  });

  it("rejects a timeout that exceeds the platform timer limit", async () => {
    const runner: ProcessRunner = async () => result("", 0, 0);
    const response = await triageFailures(
      options({ timeoutMs: 2_147_483_648 }),
      { runner }
    );
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("invalid_options");
  });

  it("runs exactly N isolation and N suite executions", async () => {
    const { runner, calls } = fakeRunner({
      iso: { x: ["passed", "passed", "passed"] },
      suite: { x: ["passed", "passed", "passed"] }
    });
    await triageFailures(options({ reruns: 3 }), { runner });
    expect(calls.filter((call) => call.mode === "iso")).toHaveLength(3);
    expect(calls.filter((call) => call.mode === "suite")).toHaveLength(3);
  });

  it("passes cwd, env, and timeout to the runner", async () => {
    const { runner, calls } = fakeRunner({
      iso: { x: repeat("passed", 5) },
      suite: { x: repeat("passed", 5) }
    });
    await triageFailures(
      options({ cwd: "/tmp/repo", env: { CI: "1" }, timeoutMs: 4_321 }),
      { runner }
    );
    expect(calls[0]?.input).toMatchObject({
      cwd: "/tmp/repo",
      env: { CI: "1" },
      timeoutMs: 4_321
    });
  });

  it("handles multiple failing tests and reports shared suite time", async () => {
    const { runner, calls } = fakeRunner({
      iso: { a: repeat("passed", 5), b: repeat("failed", 5) },
      suite: { a: repeat("passed", 5), b: repeat("failed", 5) }
    });
    const response = await triageFailures(
      options({ failingTests: ["a", "b"] }),
      { runner }
    );
    expect(response.ok).toBe(true);
    if (!response.ok) return;

    expect(calls).toHaveLength(15);
    expect(response.results).toHaveLength(2);
    expect(response.results[0]?.class).toBe("UNREPRODUCIBLE");
    expect(response.results[0]?.upperBound95).toBe(0.3);
    expect(response.results[1]?.class).toBe("REAL");
    expect(response.results[1]?.upperBound95).toBeUndefined();
    expect(response.results[0]?.totalSeconds).toBe(1);
    expect(response.totalSeconds).toBe(1.5);
  });

  it("returns an empty success without running anything", async () => {
    let called = false;
    const runner: ProcessRunner = async () => {
      called = true;
      return result("", 0, 0);
    };
    const response = await triageFailures(options({ failingTests: [] }), { runner });
    expect(response).toEqual({ ok: true, results: [], totalSeconds: 0 });
    expect(called).toBe(false);
  });

  it("respects a custom rerun count for the rule of three", async () => {
    const { runner } = fakeRunner({
      iso: { x: repeat("passed", 4) },
      suite: { x: repeat("passed", 4) }
    });
    const response = await triageFailures(options({ reruns: 4 }), { runner });
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.results[0]?.runs).toEqual({ iso: 4, suite: 4, total: 8 });
    expect(response.results[0]?.upperBound95).toBe(0.375);
  });
});

describe("triageFailures errors", () => {
  it("returns invalid_json instead of crashing on a malformed report", async () => {
    const runner: ProcessRunner = async () => result('{"testResults":[null]}', 0, 5);
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("invalid_json");
  });

  it("returns ambiguous_test when two tests share a name", async () => {
    const duplicated = JSON.stringify({
      testResults: [
        {
          assertionResults: [
            { fullName: "x", title: "x", status: "failed" },
            { fullName: "x", title: "x", status: "passed" }
          ]
        }
      ]
    });
    const runner: ProcessRunner = async () => result(duplicated, 0, 5);
    const response = await triageFailures(options({ reruns: 1 }), { runner });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("ambiguous_test");
    expect(response.error.test).toBe("x");
  });

  it("returns command_failed for a crashing command", async () => {
    const runner: ProcessRunner = async () => ({
      exitCode: 1,
      signal: null,
      stdout: "",
      stderr: "boom",
      timedOut: false,
      durationMs: 5
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("command_failed");
    expect(response.error.stage).toBe("isolation");
    expect(response.error.test).toBe("x");
    expect(response.error.stderr).toContain("boom");
  });

  it("returns invalid_json for a non-JSON report", async () => {
    const runner: ProcessRunner = async () => ({
      exitCode: 0,
      signal: null,
      stdout: "not json",
      stderr: "",
      timedOut: false,
      durationMs: 5
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("invalid_json");
    expect(response.error.stdout).toContain("not json");
  });

  it("returns timeout when the runner reports a timeout", async () => {
    let seenTimeout: number | undefined;
    const runner: ProcessRunner = async (input) => {
      seenTimeout = input.timeoutMs;
      return {
        exitCode: null,
        signal: "SIGKILL",
        stdout: "",
        stderr: "",
        timedOut: true,
        durationMs: 123
      };
    };
    const response = await triageFailures(options({ timeoutMs: 123 }), { runner });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("timeout");
    expect(response.error.stage).toBe("isolation");
    expect(seenTimeout).toBe(123);
  });

  it("returns timeout even when the runner never settles", async () => {
    const runner: ProcessRunner = () => new Promise(() => {});
    const response = await triageFailures(options({ timeoutMs: 10 }), { runner });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("timeout");
  });

  it("preserves stdout and stderr when runner cleanup takes 300ms after timeout", async () => {
    const runner: ProcessRunner = () =>
      new Promise((resolve) => {
        setTimeout(() => {
          resolve({
            exitCode: null,
            signal: "SIGKILL",
            stdout: "partial stdout",
            stderr: "partial stderr",
            timedOut: true,
            durationMs: 310
          });
        }, 300);
      });
    const response = await triageFailures(options({ timeoutMs: 10 }), { runner });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("timeout");
    expect(response.error.stdout).toBe("partial stdout");
    expect(response.error.stderr).toBe("partial stderr");
  });

  it("returns runner_error when the runner throws", async () => {
    const runner: ProcessRunner = async () => {
      throw new Error("spawn failed");
    };
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("runner_error");
    expect(response.error.message).toContain("spawn failed");
  });

  it("returns test_not_found when the report omits the test", async () => {
    const runner: ProcessRunner = async () =>
      result(report([{ name: "other", status: "passed" }]), 0, 5);
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("test_not_found");
    expect(response.error.test).toBe("x");
  });

  it("returns test_not_found in the suite stage", async () => {
    const { runner } = fakeRunner({
      iso: { x: repeat("passed", 5) },
      suite: {}
    });
    const response = await triageFailures(options(), { runner });
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("test_not_found");
    expect(response.error.stage).toBe("suite");
  });

  it("returns invalid_options for an unterminated command quote", async () => {
    const runner: ProcessRunner = async () => result("", 0, 0);
    const response = await triageFailures(
      options({ testCommand: 'npx vitest "unterminated' }),
      { runner }
    );
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("invalid_options");
    expect(response.error.stage).toBe("options");
  });

  it("returns invalid_options for bad option values", async () => {
    const runner: ProcessRunner = async () => result("", 0, 0);
    const cases: TriageOptions[] = [
      options({ testCommand: "   " }),
      options({ reruns: 0 }),
      options({ timeoutMs: 0 }),
      options({ failingTests: [""] }),
      options({ env: { TOKEN: 1 } as unknown as Record<string, string> })
    ];
    for (const item of cases) {
      const response = await triageFailures(item, { runner });
      expect(response.ok).toBe(false);
      if (!response.ok) expect(response.error.kind).toBe("invalid_options");
    }
  });

  it("requires a runner dependency", async () => {
    const response = await triageFailures(
      options(),
      undefined as unknown as { runner: ProcessRunner }
    );
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.error.kind).toBe("invalid_options");
  });
});