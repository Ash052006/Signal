import { buildVitestCommand, escapeRegExp } from "./triage-command.js";
import {
  failureSignatures,
  findAssertions,
  isFailedAssertion,
  isNotRunAssertion,
  parseVitestReport
} from "./triage-json.js";
import type { VitestReport } from "./triage-json.js";
import type {
  ProcessRunInput,
  ProcessRunResult,
  TriageClass,
  TriageDeps,
  TriageErrorDetail,
  TriageErrorKind,
  TriageFailure,
  TriageOptions,
  TriageResponse,
  TriageResult,
  TriageStage
} from "./triage-types.js";

const DEFAULT_RERUNS = 5;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 2_147_483_647;
const BASE_SEED = 1000;
const TIMEOUT_GRACE_MS = 250;
const OUTPUT_TAIL = 2_000;

interface ModeStats {
  failures: number;
  notRun: number;
  signatures: string[];
  durationMs: number;
}

class RunnerTimeoutError extends Error {}

/** The classification table, applied to the two observed failure fractions. */
export function classifyFractions(rIso: number, rSuite: number): TriageClass {
  if (!Number.isFinite(rIso) || !Number.isFinite(rSuite)) {
    throw new Error("Failure fractions must be finite numbers.");
  }
  if (rIso === 1 && rSuite === 1) return "REAL";
  if (rIso === 0 && rSuite === 0) return "UNREPRODUCIBLE";

  const isoAtEdge = rIso === 0 || rIso === 1;
  const suiteAtEdge = rSuite === 0 || rSuite === 1;
  if (isoAtEdge && suiteAtEdge && rIso !== rSuite) return "ORDER_DEPENDENT";
  return "FLAKY";
}

function vitestPattern(name: string): string {
  const normalized = name.replace(/\s*\>\s*/g, " ").replace(/\s+/g, " ").trim();
  return escapeRegExp(normalized);
}

function tail(value: string): string | undefined {
  if (value.length === 0) return undefined;
  return value.length > OUTPUT_TAIL ? value.slice(-OUTPUT_TAIL) : value;
}

function failure(
  kind: TriageErrorKind,
  message: string,
  stage: TriageStage,
  details: {
    test?: string;
    exitCode?: number | null;
    stderr?: string;
    stdout?: string;
  } = {}
): TriageFailure {
  const error: TriageErrorDetail = { kind, message, stage };
  if (details.test !== undefined) error.test = details.test;
  if (details.exitCode !== undefined) error.exitCode = details.exitCode;
  if (details.stderr !== undefined) error.stderr = details.stderr;
  if (details.stdout !== undefined) error.stdout = details.stdout;
  return { ok: false, error };
}

function contextFor(stage: TriageStage, test?: string): string {
  if (stage === "isolation" && test) return ` while running "${test}" in isolation`;
  if (stage === "suite" && test) return ` while checking "${test}" in the shuffled suite`;
  if (stage === "suite") return " while running the shuffled suite";
  return "";
}

function validateOptions(options: TriageOptions): TriageFailure | undefined {
  if (!options || typeof options !== "object") {
    return failure("invalid_options", "options must be an object.", "options");
  }
  if (typeof options.testCommand !== "string" || options.testCommand.trim().length === 0) {
    return failure("invalid_options", "testCommand must be a non-empty string.", "options");
  }
  if (!Array.isArray(options.failingTests)) {
    return failure("invalid_options", "failingTests must be an array of test names.", "options");
  }
  for (const name of options.failingTests) {
    if (typeof name !== "string" || name.trim().length === 0) {
      return failure("invalid_options", "Every failing test name must be a non-empty string.", "options");
    }
  }

  const reruns = options.reruns ?? DEFAULT_RERUNS;
  if (!Number.isInteger(reruns) || reruns < 1) {
    return failure("invalid_options", "reruns must be a positive integer.", "options");
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    return failure(
      "invalid_options",
      `timeoutMs must be an integer between 1 and ${MAX_TIMEOUT_MS}.`,
      "options"
    );
  }

  if (options.cwd !== undefined && typeof options.cwd !== "string") {
    return failure("invalid_options", "cwd must be a string when provided.", "options");
  }

  if (options.env !== undefined) {
    if (options.env === null || typeof options.env !== "object" || Array.isArray(options.env)) {
      return failure("invalid_options", "env must be an object when provided.", "options");
    }
    for (const [key, value] of Object.entries(options.env)) {
      if (typeof value !== "string") {
        return failure(
          "invalid_options",
          `env value for "${key}" must be a string.`,
          "options"
        );
      }
    }
  }

  return undefined;
}

async function runOnce(
  deps: TriageDeps,
  input: ProcessRunInput,
  stage: TriageStage,
  test: string | undefined,
  timeoutMs: number
): Promise<{ ok: true; result: ProcessRunResult } | TriageFailure> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const runnerPromise = deps.runner(input);
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new RunnerTimeoutError("timeout")),
        timeoutMs + TIMEOUT_GRACE_MS
      );
    });

    const result = await Promise.race([runnerPromise, timeoutPromise]);

    if (result.timedOut) {
      return failure(
        "timeout",
        `Vitest timed out after ${timeoutMs}ms${contextFor(stage, test)}.`,
        stage,
        {
          ...(test !== undefined ? { test } : {}),
          exitCode: result.exitCode,
          stderr: tail(result.stderr),
          stdout: tail(result.stdout)
        }
      );
    }

    return { ok: true, result };
  } catch (error) {
    if (error instanceof RunnerTimeoutError) {
      return failure(
        "timeout",
        `Vitest timed out after ${timeoutMs}ms${contextFor(stage, test)}.`,
        stage,
        { ...(test !== undefined ? { test } : {}) }
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    return failure(
      "runner_error",
      `Could not run Vitest: ${message}${contextFor(stage, test)}.`,
      stage,
      { ...(test !== undefined ? { test } : {}) }
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface ExecuteSuccess {
  ok: true;
  report: VitestReport;
  durationMs: number;
}

async function executeVitest(
  deps: TriageDeps,
  options: TriageOptions,
  extraArgs: string[],
  stage: TriageStage,
  test: string | undefined,
  timeoutMs: number
): Promise<ExecuteSuccess | TriageFailure> {
  let invocation;
  try {
    invocation = buildVitestCommand(options.testCommand, extraArgs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return failure("invalid_options", `Invalid testCommand: ${message}`, "options");
  }

  const input: ProcessRunInput = {
    command: invocation.command,
    args: invocation.args,
    timeoutMs
  };
  if (options.cwd !== undefined) input.cwd = options.cwd;
  if (options.env !== undefined) input.env = options.env;

  const outcome = await runOnce(deps, input, stage, test, timeoutMs);
  if (!outcome.ok) return outcome;

  const result = outcome.result;
  const durationMs = Number.isFinite(result.durationMs) ? result.durationMs : 0;

  if (result.exitCode === null) {
    return failure(
      "command_failed",
      `Vitest was terminated by ${result.signal ?? "a signal"}${contextFor(stage, test)}.`,
      stage,
      {
        ...(test !== undefined ? { test } : {}),
        exitCode: null,
        stderr: tail(result.stderr),
        stdout: tail(result.stdout)
      }
    );
  }

  if (result.exitCode > 1) {
    return failure(
      "command_failed",
      `Vitest exited with code ${result.exitCode}${contextFor(stage, test)}.`,
      stage,
      {
        ...(test !== undefined ? { test } : {}),
        exitCode: result.exitCode,
        stderr: tail(result.stderr),
        stdout: tail(result.stdout)
      }
    );
  }

  let report: VitestReport | undefined;
  try {
    report = parseVitestReport(result.stdout);
  } catch {
    if (result.stderr.trim().length > 0) {
      try {
        report = parseVitestReport(result.stderr);
      } catch {
        report = undefined;
      }
    }
  }

  if (!report) {
    if (result.stdout.trim().length === 0 && result.stderr.trim().length === 0) {
      return failure(
        "invalid_json",
        `Vitest produced no output${contextFor(stage, test)}; expected a JSON report.`,
        stage,
        { ...(test !== undefined ? { test } : {}), exitCode: result.exitCode }
      );
    }
    if (result.stdout.trim().length === 0 && result.exitCode !== 0) {
      return failure(
        "command_failed",
        `Vitest exited with code ${result.exitCode} without a JSON report${contextFor(stage, test)}.`,
        stage,
        {
          ...(test !== undefined ? { test } : {}),
          exitCode: result.exitCode,
          stderr: tail(result.stderr),
          stdout: tail(result.stdout)
        }
      );
    }
    return failure(
      "invalid_json",
      `Vitest did not emit valid JSON${contextFor(stage, test)}.`,
      stage,
      {
        ...(test !== undefined ? { test } : {}),
        exitCode: result.exitCode,
        stderr: tail(result.stderr),
        stdout: tail(result.stdout)
      }
    );
  }

  return { ok: true, report, durationMs };
}

function seconds(milliseconds: number): number {
  return Number((milliseconds / 1000).toFixed(3));
}

/**
 * Classify failing Vitest tests by running each alone and the shuffled suite.
 *
 * The shuffled suite is executed N times once, then every failing test is scored
 * against those same runs. The evidence for a given test does not depend on
 * which other failing test is being analyzed, so this avoids N x tests runs.
 *
 * Process errors, timeouts, and invalid JSON are returned as error objects; this
 * function does not throw for command failures.
 */
export async function triageFailures(
  options: TriageOptions,
  deps: TriageDeps
): Promise<TriageResponse> {
  const invalid = validateOptions(options);
  if (invalid) return invalid;
  if (!deps || typeof deps.runner !== "function") {
    return failure("invalid_options", "A process runner dependency is required.", "options");
  }

  const reruns = options.reruns ?? DEFAULT_RERUNS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const failingTests = options.failingTests.map((name) => name.trim());

  if (failingTests.length === 0) {
    return { ok: true, results: [], totalSeconds: 0 };
  }

  const isoStats: ModeStats[] = failingTests.map(() => ({
    failures: 0,
    notRun: 0,
    signatures: [],
    durationMs: 0
  }));
  let elapsedMs = 0;

  for (let testIndex = 0; testIndex < failingTests.length; testIndex += 1) {
    const name = failingTests[testIndex];
    const stats = isoStats[testIndex];
    if (name === undefined || !stats) continue;

    for (let run = 0; run < reruns; run += 1) {
      const outcome = await executeVitest(
        deps,
        options,
        ["--reporter=json", "--testNamePattern", vitestPattern(name)],
        "isolation",
        name,
        timeoutMs
      );
      if (!outcome.ok) return outcome;

      elapsedMs += outcome.durationMs;
      stats.durationMs += outcome.durationMs;

      const matches = findAssertions(outcome.report, name);
      if (matches.length === 0) {
        return failure(
          "test_not_found",
          `Test "${name}" was not found in the Vitest JSON report (isolation run ${run + 1}/${reruns}).`,
          "isolation",
          { test: name }
        );
      }
      if (matches.length > 1) {
        return failure(
          "ambiguous_test",
          `Test "${name}" matched ${matches.length} assertions in the isolation run; pass the full suite > name.`,
          "isolation",
          { test: name }
        );
      }
      const assertion = matches[0];
      if (!assertion) continue;
      if (isFailedAssertion(assertion)) {
        stats.failures += 1;
        stats.signatures.push(...failureSignatures(assertion));
      } else if (isNotRunAssertion(assertion)) {
        stats.notRun += 1;
      } else if (isNotRunAssertion(assertion)) {
        stats.notRun += 1;
      }
    }
  }

  const suiteStats: ModeStats[] = failingTests.map(() => ({
    failures: 0,
    notRun: 0,
    signatures: [],
    durationMs: 0
  }));
  let suiteDurationMs = 0;

  for (let run = 0; run < reruns; run += 1) {
    const seed = BASE_SEED + run;
    const outcome = await executeVitest(
      deps,
      options,
      ["--reporter=json", "--sequence.shuffle", `--sequence.seed=${seed}`],
      "suite",
      undefined,
      timeoutMs
    );
    if (!outcome.ok) return outcome;

    elapsedMs += outcome.durationMs;
    suiteDurationMs += outcome.durationMs;

    for (let testIndex = 0; testIndex < failingTests.length; testIndex += 1) {
      const name = failingTests[testIndex];
      const stats = suiteStats[testIndex];
      if (name === undefined || !stats) continue;

      const matches = findAssertions(outcome.report, name);
      if (matches.length === 0) {
        return failure(
          "test_not_found",
          `Test "${name}" was not found in the Vitest JSON report (shuffled suite run ${run + 1}/${reruns}, seed ${seed}).`,
          "suite",
          { test: name }
        );
      }
      if (matches.length > 1) {
        return failure(
          "ambiguous_test",
          `Test "${name}" matched ${matches.length} assertions in the shuffled suite; pass the full suite > name.`,
          "suite",
          { test: name }
        );
      }
      const assertion = matches[0];
      if (!assertion) continue;
      if (isFailedAssertion(assertion)) {
        stats.failures += 1;
        stats.signatures.push(...failureSignatures(assertion));
      } else if (isNotRunAssertion(assertion)) {
        stats.notRun += 1;
      } else if (isNotRunAssertion(assertion)) {
        stats.notRun += 1;
      }
    }
  }

  const results: TriageResult[] = [];
  for (let testIndex = 0; testIndex < failingTests.length; testIndex += 1) {
    const name = failingTests[testIndex];
    const iso = isoStats[testIndex];
    const suite = suiteStats[testIndex];
    if (name === undefined || !iso || !suite) continue;

    const isoExecuted = reruns - iso.notRun;
    const suiteExecuted = reruns - suite.notRun;
    const executedRuns = isoExecuted + suiteExecuted;
    const notRunCount = iso.notRun + suite.notRun;
    const rIso = isoExecuted === 0 ? 0 : iso.failures / isoExecuted;
    const rSuite = suiteExecuted === 0 ? 0 : suite.failures / suiteExecuted;
    const classification =
      notRunCount > 0 || executedRuns === 0
        ? "INCONCLUSIVE"
        : classifyFractions(rIso, rSuite);
    const result: TriageResult = {
      name,
      class: classification,
      rIso,
      rSuite,
      runs: { iso: reruns, suite: reruns, total: reruns * 2 },
      notRunCount,
      executedRuns,
      errorSignatures: [...new Set([...iso.signatures, ...suite.signatures])],
      totalSeconds: seconds(iso.durationMs + suiteDurationMs)
    };
    if (classification === "UNREPRODUCIBLE" && executedRuns > 0) {
      result.upperBound95 = 3 / executedRuns;
    }
    results.push(result);
  }

  return { ok: true, results, totalSeconds: seconds(elapsedMs) };
}