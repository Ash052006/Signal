import { classifyFailures } from "./classify.js";
import { parseTestOutput } from "./parse.js";
import { buildQuarantinePlan } from "./quarantine.js";
import { detectTestTampering } from "./tampering.js";
import type { AnalysisResult, AnalyzeInput, TestRun } from "./types.js";
import { buildVerdict } from "./verdict.js";

function runFromOutput(output: string, format: AnalyzeInput["format"], id: string): TestRun {
  const parsed = parseTestOutput(output, format ?? "auto");
  const run: TestRun = { id, tests: parsed.tests };
  if (parsed.warnings.length > 0) run.parseWarnings = parsed.warnings;
  return run;
}

/** Parse, classify, scan for tampering, plan quarantine, and build one verdict. */
export function analyze(input: AnalyzeInput): AnalysisResult {
  const warnings: string[] = [];
  let initial: TestRun;

  if (input.initial) {
    initial = input.initial;
  } else if (input.initialOutput) {
    initial = runFromOutput(input.initialOutput, input.format, "initial");
    for (const warning of initial.parseWarnings ?? []) warnings.push(`initial: ${warning}`);
  } else {
    throw new Error("analyze requires either `initial` or `initialOutput`.");
  }
  const reruns: TestRun[] = input.reruns ? [...input.reruns] : [];
  if (!input.reruns && input.rerunOutputs) {
    input.rerunOutputs.forEach((output, index) => {
      const run = runFromOutput(output, input.format, `rerun-${index + 1}`);
      reruns.push(run);
      for (const warning of run.parseWarnings ?? []) {
        warnings.push(`rerun ${index + 1}: ${warning}`);
      }
    });
  }

  const classifications = classifyFailures({
    initial,
    reruns,
    ...(input.orderProbes ? { orderProbes: input.orderProbes } : {})
  });
  const tampering = input.diff ? detectTestTampering(input.diff) : [];
  const quarantine = buildQuarantinePlan({
    classifications,
    tampering,
    ...(input.existingQuarantine ? { existing: input.existingQuarantine } : {})
  });

  let verdict = buildVerdict({ classifications, tampering });
  if (initial.tests.length === 0 && verdict.result !== "fail") {
    warnings.push("No test results were parsed from the initial run.");
    verdict = {
      result: "mixed",
      blocksMerge: false,
      counts: verdict.counts,
      tamperingCount: verdict.tamperingCount,
      reasons: ["No test results were parsed; Signal cannot verify this change."]
    };
  }

  return {
    initial,
    reruns,
    classifications,
    tampering,
    quarantine,
    verdict,
    warnings
  };
}
