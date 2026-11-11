import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { escapeRegExp, triageFailures } from "@signal/core";
import type { ProcessRunner, ProcessRunResult, TriageClass } from "@signal/core";

type GroundTruth = TriageClass | "STABLE";

interface SynthTest {
  name: string;
  truth: GroundTruth;
  flakeP?: number;
}

interface SynthSuite {
  id: string;
  tests: SynthTest[];
}

interface ClassMetrics {
  precision: number;
  recall: number;
  tp: number;
  fp: number;
  fn: number;
  support: number;
}

interface Tier1Run {
  reruns: number;
  accuracy: number;
  macroPrecision: number;
  macroRecall: number;
  confusion: Record<TriageClass, Record<TriageClass, number>>;
  metrics: Record<TriageClass, ClassMetrics>;
  runtimeMs: number;
  avgSuiteMs: number;
  simulatedRuntimeMs: number;
  fakeRuns: number;
}

const CLASSES: TriageClass[] = ["REAL", "FLAKY", "ORDER_DEPENDENT", "UNREPRODUCIBLE"];
const RERUNS = [3, 5, 10];
const DEFAULT_SEED = 20261026;
const DEFAULT_SUITES = 200;
const resultsDir = fileURLToPath(new URL("./results/", import.meta.url));

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

function positiveInt(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${label} must be a positive integer, received "${value}".`);
  }
  return parsed;
}

/** Deterministic structural PRNG. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic per-run flake draw, independent of execution order. */
function hash01(
  seed: number,
  suite: string,
  name: string,
  mode: "iso" | "suite",
  run: number
): number {
  let hash = 2166136261;
  const input = `${seed}\u0000${suite}\u0000${name}\u0000${mode}\u0000${run}`;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 4294967296;
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    const left = copy[index];
    const right = copy[swap];
    if (left === undefined || right === undefined) continue;
    copy[index] = right;
    copy[swap] = left;
  }
  return copy;
}

function generateSuites(count: number, seed: number): SynthSuite[] {
  const random = mulberry32(seed);
  const suites: SynthSuite[] = [];

  for (let suiteIndex = 0; suiteIndex < count; suiteIndex += 1) {
    const id = `s${String(suiteIndex + 1).padStart(3, "0")}`;
    const tests: SynthTest[] = [];
    let testIndex = 0;
    const add = (truth: GroundTruth, flakeP?: number): void => {
      const name = `${id}/t${String(testIndex + 1).padStart(2, "0")}`;
      tests.push({ name, truth, ...(flakeP !== undefined ? { flakeP } : {}) });
      testIndex += 1;
    };

    for (let i = 0; i < 2; i += 1) add("STABLE");
    const real = 2 + Math.floor(random() * 3);
    for (let i = 0; i < real; i += 1) add("REAL");
    const flaky = 3 + Math.floor(random() * 4);
    for (let i = 0; i < flaky; i += 1) {
      const flakeP = 0.05 + Math.round(random() * 45) / 100;
      add("FLAKY", flakeP);
    }
    const order = 1 + Math.floor(random() * 2);
    for (let i = 0; i < order; i += 1) add("ORDER_DEPENDENT");
    add("UNREPRODUCIBLE");

    suites.push({ id, tests: shuffle(tests, random) });
  }

  return suites;
}

function failed(test: SynthTest, mode: "iso" | "suite", seed: number, suite: string, run: number): boolean {
  if (test.truth === "STABLE") return false;
  if (test.truth === "REAL") return true;
  if (test.truth === "UNREPRODUCIBLE") return false;
  if (test.truth === "ORDER_DEPENDENT") return mode === "suite";
  return hash01(seed, suite, test.name, mode, run) < (test.flakeP ?? 0);
}

function report(assertions: Array<{ name: string; failed: boolean }>): string {
  return JSON.stringify({
    testResults: [
      {
        name: "synthetic.test.ts",
        assertionResults: assertions.map((assertion) => ({
          fullName: assertion.name,
          title: assertion.name,
          ancestorTitles: [],
          status: assertion.failed ? "failed" : "passed",
          failureMessages: assertion.failed
            ? [`Error: ${assertion.name} failed\n    at synthetic.test.ts:1`]
            : []
        }))
      }
    ]
  });
}

function result(stdout: string, exitCode: number): ProcessRunResult {
  return { exitCode, signal: null, stdout, stderr: "", timedOut: false, durationMs: 2 };
}

function makeFakeRunner(suite: SynthSuite, seed: number): { runner: ProcessRunner; calls: () => number } {
  const isoRuns = new Map<string, number>();
  let suiteRun = 0;
  let calls = 0;

  const runner: ProcessRunner = async (input) => {
    calls += 1;
    const args = input.args;

    if (args.includes("--sequence.shuffle")) {
      const run = suiteRun;
      suiteRun += 1;
      const assertions = suite.tests.map((test) => ({
        name: test.name,
        failed: failed(test, "suite", seed, suite.id, run)
      }));
      return result(report(assertions), assertions.some((item) => item.failed) ? 1 : 0);
    }

    const patternIndex = args.indexOf("--testNamePattern");
    const pattern = patternIndex === -1 ? "" : args[patternIndex + 1] ?? "";
    const test = suite.tests.find((item) => escapeRegExp(item.name) === pattern);
    if (!test) throw new Error(`Fake runner could not resolve pattern "${pattern}".`);

    const run = isoRuns.get(test.name) ?? 0;
    isoRuns.set(test.name, run + 1);
    const didFail = failed(test, "iso", seed, suite.id, run);
    return result(report([{ name: test.name, failed: didFail }]), didFail ? 1 : 0);
  };

  return { runner, calls: () => calls };
}

function emptyConfusion(): Record<TriageClass, Record<TriageClass, number>> {
  const matrix = {} as Record<TriageClass, Record<TriageClass, number>>;
  for (const actual of CLASSES) {
    matrix[actual] = {} as Record<TriageClass, number>;
    for (const predicted of CLASSES) matrix[actual][predicted] = 0;
  }
  return matrix;
}

function metricsFor(confusion: Record<TriageClass, Record<TriageClass, number>>): Record<TriageClass, ClassMetrics> {
  const metrics = {} as Record<TriageClass, ClassMetrics>;
  for (const actual of CLASSES) {
    const tp = confusion[actual][actual];
    let fp = 0;
    let fn = 0;
    let support = 0;
    for (const other of CLASSES) {
      support += confusion[actual][other];
      if (other !== actual) fn += confusion[actual][other];
      if (other !== actual) fp += confusion[other][actual];
    }
    metrics[actual] = {
      precision: tp + fp === 0 ? 0 : tp / (tp + fp),
      recall: tp + fn === 0 ? 0 : tp / (tp + fn),
      tp,
      fp,
      fn,
      support
    };
  }
  return metrics;
}

async function main(): Promise<void> {
  const seed = positiveInt(arg("--seed"), DEFAULT_SEED, "seed");
  const suiteCount = positiveInt(arg("--suites"), DEFAULT_SUITES, "suites");
  const suites = generateSuites(suiteCount, seed);

  const groundTruth = {} as Record<TriageClass, number>;
  for (const actual of CLASSES) groundTruth[actual] = 0;
  for (const suite of suites) {
    for (const test of suite.tests) {
      if (test.truth !== "STABLE") groundTruth[test.truth] += 1;
    }
  }

  const runs: Tier1Run[] = [];

  for (const reruns of RERUNS) {
    const started = performance.now();
    const confusion = emptyConfusion();
    let simulatedRuntimeMs = 0;
    let fakeRuns = 0;

    for (const suite of suites) {
      const fake = makeFakeRunner(suite, seed);
      const failingTests = suite.tests
        .filter((test) => test.truth !== "STABLE")
        .map((test) => test.name);
      const response = await triageFailures(
        {
          testCommand: "vitest run",
          failingTests,
          reruns,
          cwd: ".",
          timeoutMs: 60_000
        },
        { runner: fake.runner }
      );

      if (!response.ok) {
        throw new Error(`Suite ${suite.id} failed: ${response.error.kind}: ${response.error.message}`);
      }

      simulatedRuntimeMs += response.totalSeconds * 1000;
      fakeRuns += fake.calls();

      const truthByName = new Map(suite.tests.map((test) => [test.name, test.truth]));
      for (const classified of response.results) {
        const actual = truthByName.get(classified.name);
        if (!actual || actual === "STABLE") {
          throw new Error(`Unknown ground truth for ${classified.name}.`);
        }
        confusion[actual][classified.class] += 1;
      }
    }

    const runtimeMs = performance.now() - started;
    const metrics = metricsFor(confusion);
    const total = CLASSES.reduce((sum, actual) => sum + metrics[actual].support, 0);
    const correct = CLASSES.reduce((sum, actual) => sum + confusion[actual][actual], 0);

    runs.push({
      reruns,
      accuracy: total === 0 ? 0 : correct / total,
      macroPrecision: CLASSES.reduce((sum, item) => sum + metrics[item].precision, 0) / CLASSES.length,
      macroRecall: CLASSES.reduce((sum, item) => sum + metrics[item].recall, 0) / CLASSES.length,
      confusion,
      metrics,
      runtimeMs,
      avgSuiteMs: runtimeMs / suites.length,
      simulatedRuntimeMs,
      fakeRuns
    });
  }

  await mkdir(resultsDir, { recursive: true });
  const output = { seed, suites: suiteCount, reruns: RERUNS, groundTruth, runs };
  await writeFile(join(resultsDir, "tier1.json"), `${JSON.stringify(output, null, 2)}\n`, "utf8");

  const header = [
    "reruns",
    "class",
    "precision",
    "recall",
    "tp",
    "fp",
    "fn",
    "support",
    "runtimeMs",
    "avgSuiteMs",
    "simulatedRuntimeMs",
    "fakeRuns"
  ];
  const rows = [header.join(",")];
  for (const run of runs) {
    for (const actual of CLASSES) {
      const metric = run.metrics[actual];
      rows.push(
        [
          run.reruns,
          actual,
          metric.precision.toFixed(4),
          metric.recall.toFixed(4),
          metric.tp,
          metric.fp,
          metric.fn,
          metric.support,
          run.runtimeMs.toFixed(1),
          run.avgSuiteMs.toFixed(3),
          run.simulatedRuntimeMs.toFixed(1),
          run.fakeRuns
        ].join(",")
      );
    }
  }
  await writeFile(join(resultsDir, "tier1.csv"), `${rows.join("\n")}\n`, "utf8");

  console.log(`tier1: seed=${seed} suites=${suiteCount}`);
  for (const run of runs) {
    console.log(
      `N=${String(run.reruns).padStart(2)}  accuracy=${run.accuracy.toFixed(3)}  macroP=${run.macroPrecision.toFixed(3)}  macroR=${run.macroRecall.toFixed(3)}  runtime=${run.runtimeMs.toFixed(0)}ms  fakeRuns=${run.fakeRuns}`
    );
    for (const actual of CLASSES) {
      const metric = run.metrics[actual];
      console.log(
        `    ${actual.padEnd(17)} P=${metric.precision.toFixed(3)} R=${metric.recall.toFixed(3)} support=${metric.support}`
      );
    }
  }
  console.log(`wrote ${join(resultsDir, "tier1.json")} and ${join(resultsDir, "tier1.csv")}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});