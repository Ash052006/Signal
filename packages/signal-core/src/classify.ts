import { testId } from "./ids.js";
import type {
  FailureClass,
  FailureClassification,
  OrderProbe,
  TestCaseResult,
  TestRun
} from "./types.js";

export interface ClassifyInput {
  initial: TestRun;
  reruns: TestRun[];
  orderProbes?: OrderProbe[];
}

const ENVIRONMENTAL_SIGNATURE =
  /(timeout|timed out|econnreset|econnrefused|enotfound|eai_again|socket hang up|network|rate limit|\b429\b|\b50[234]\b)/i;

function indexRun(run: TestRun): Map<string, TestCaseResult> {
  const map = new Map<string, TestCaseResult>();
  for (const test of run.tests) map.set(testId(test), test);
  return map;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function confidenceFor(
  classification: FailureClass,
  executions: number,
  observedFails: number,
  observedPasses: number
): "high" | "medium" | "low" {
  if (executions === 0) return "high";
  if (classification === "REAL") return executions >= 2 ? "high" : "medium";
  if (classification === "ORDER_DEPENDENT") return "high";
  if (classification === "FLAKY") {
    return executions >= 3 && observedFails > 0 && observedPasses > 0 ? "high" : "medium";
  }
  return executions >= 2 ? "high" : "medium";
}

function classifyOne(
  initialTest: TestCaseResult,
  reruns: TestRun[],
  probes: OrderProbe[]
): FailureClassification {
  const id = testId(initialTest);
  let passes = 0;
  let fails = 0;
  let notRun = 0;
  const messages: string[] = [];

  for (const run of reruns) {
    const observed = indexRun(run).get(id);
    if (!observed) {
      notRun += 1;
      continue;
    }
    if (observed.status === "failed") {
      fails += 1;
      if (observed.message) messages.push(observed.message);
    } else if (observed.status === "passed") {
      passes += 1;
    } else {
      notRun += 1;
    }
  }

  const executions = passes + fails;
  const evidence: string[] = [
    `initial run: failed`,
    `reruns: ${reruns.length} (${fails} failed, ${passes} passed, ${notRun} not run)`
  ];
  if (messages.length > 0) {
    evidence.push(`rerun message: ${messages[0]?.slice(0, 240) ?? ""}`);
  }

  const passingProbe = probes.find((probe) => probe.status === "passed");
  let classification: FailureClass;
  let reason: string;

  if (executions === 0) {
    classification = "UNREPRODUCIBLE";
    reason =
      reruns.length === 0
        ? "no reruns were provided, so the failure could not be reproduced"
        : "the test did not run in any rerun, so the failure could not be reproduced";
  } else if (passingProbe) {
    classification = "ORDER_DEPENDENT";
    reason = `test passed in ${passingProbe.mode} mode but failed in the full run`;
    evidence.push(`order probe: passed in ${passingProbe.mode} mode`);
  } else if (fails === executions) {
    classification = "REAL";
    reason = `test failed in every rerun that executed it (${fails}/${executions})`;
  } else if (passes > 0 && fails > 0) {
    classification = "FLAKY";
    reason = `test both passed and failed across reruns (${passes} passed, ${fails} failed)`;
  } else {
    classification = "UNREPRODUCIBLE";
    reason = `test passed in every rerun that executed it (${passes}/${executions}); failure was not reproduced`;
  }

  const probeSummary = probes
    .filter((probe) => probe.status !== "not_run")
    .map((probe) => `${probe.mode}=${probe.status}`);
  if (probeSummary.length > 0) {
    evidence.push(`order probes: ${probeSummary.join(", ")}`);
  }
  if (initialTest.message && ENVIRONMENTAL_SIGNATURE.test(initialTest.message)) {
    evidence.push(`initial message looks environmental: ${initialTest.message.slice(0, 240)}`);
  }
  if (reruns.length === 0) {
    evidence.push("no rerun evidence; confidence is low");
  }

  const confidence: "high" | "medium" | "low" =
    reruns.length === 0 ? "low" : confidenceFor(classification, executions, fails, passes);

  return {
    testId: id,
    name: initialTest.name,
    ...(initialTest.file ? { file: initialTest.file } : {}),
    classification,
    confidence,
    evidence: unique([reason, ...evidence]),
    observed: {
      initial: 1,
      reruns: reruns.length,
      passes,
      fails,
      notRun
    }
  };
}

const ORDER: Record<FailureClass, number> = {
  REAL: 0,
  FLAKY: 1,
  ORDER_DEPENDENT: 2,
  UNREPRODUCIBLE: 3
};

/** Classify every test that failed in the initial run. Pure and deterministic. */
export function classifyFailures(input: ClassifyInput): FailureClassification[] {
  const probes = input.orderProbes ?? [];
  const failures = input.initial.tests.filter((test) => test.status === "failed");

  return failures
    .map((test) =>
      classifyOne(
        test,
        input.reruns,
        probes.filter((probe) => probe.testId === testId(test))
      )
    )
    .sort(
      (a, b) =>
        ORDER[a.classification] - ORDER[b.classification] || a.testId.localeCompare(b.testId)
    );
}
