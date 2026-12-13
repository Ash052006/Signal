import type { CheckTamperingFinding } from "./check-tampering-types.js";
import type { TriageClass, TriageResult } from "./triage-types.js";

export type ReportResult = "pass" | "fail" | "mixed";

export interface ReportQuarantineEntry {
  test: string;
  class: TriageClass;
  evidence: string[];
  timestamp: string;
}

export interface ReportInput {
  triage: { results: TriageResult[] };
  tampering: { findings: CheckTamperingFinding[] };
  quarantine?: ReportQuarantineEntry[];
  title?: string;
}

export interface SignalReport {
  result: ReportResult;
  title: string;
  summary: string;
  body: string;
}

function countClasses(results: TriageResult[]): Record<TriageClass, number> {
  const counts: Record<TriageClass, number> = {
    REAL: 0,
    FLAKY: 0,
    ORDER_DEPENDENT: 0,
    UNREPRODUCIBLE: 0,
    INCONCLUSIVE: 0
  };
  for (const result of results) counts[result.class] += 1;
  return counts;
}

function list(items: string[], empty: string): string {
  return items.length > 0 ? items.join("\n") : empty;
}

/**
 * Combine triage and tampering evidence into one report.
 *
 * fail  -> any REAL failure remains, or any HIGH tampering
 * mixed -> only non-real failures remain, or any MEDIUM tampering
 * pass  -> everything else (LOW tampering alone does not block)
 */
export function buildReport(input: ReportInput): SignalReport {
  const quarantineByTest = new Map(
    (input.quarantine ?? []).map((entry) => [entry.test, entry])
  );
  const remaining = input.triage.results.filter((result) => {
    const entry = quarantineByTest.get(result.name);
    if (!entry) return true;
    // A stale non-REAL quarantine entry must never mask a newly detected REAL defect.
    return result.class === "REAL" && entry.class !== "REAL";
  });
  const nonReal = remaining.filter(
    (result) => result.class !== "REAL" && result.class !== "INCONCLUSIVE"
  );
  const inconclusive = remaining.filter((result) => result.class === "INCONCLUSIVE");
  const real = remaining.filter((result) => result.class === "REAL");

  const high = input.tampering.findings.filter((finding) => finding.severity === "HIGH");
  const medium = input.tampering.findings.filter((finding) => finding.severity === "MEDIUM");
  const low = input.tampering.findings.filter((finding) => finding.severity === "LOW");

  let result: ReportResult;
  if (real.length > 0 || high.length > 0) {
    result = "fail";
  } else if (nonReal.length > 0 || inconclusive.length > 0 || medium.length > 0) {
    result = "mixed";
  } else {
    result = "pass";
  }

  const counts = countClasses(remaining);
  const summaryParts: string[] = [];
  if (real.length > 0) summaryParts.push(`${real.length} REAL failure(s) remain`);
  if (high.length > 0) summaryParts.push(`${high.length} HIGH tampering finding(s)`);
  if (nonReal.length > 0) summaryParts.push(`${nonReal.length} non-real failure(s) remain`);
  if (inconclusive.length > 0) {
    summaryParts.push(
      `${inconclusive.length} INCONCLUSIVE test(s) were skipped or had no executed runs`
    );
  }
  if (medium.length > 0) summaryParts.push(`${medium.length} MEDIUM tampering finding(s)`);
  if (summaryParts.length === 0) {
    summaryParts.push(
      low.length > 0
        ? `No blocking failures; ${low.length} LOW tampering finding(s) noted`
        : "No blocking failures or tampering"
    );
  }

  const title = input.title ?? `Signal report: ${result}`;
  const tamperingFiles = new Set(input.tampering.findings.map((finding) => finding.file));

  const tested: string[] = [
    `- ${input.triage.results.length} failing test(s) from the latest triage.`,
    `- ${input.tampering.findings.length} tampering finding(s) across ${tamperingFiles.size} file(s).`
  ];
  for (const item of input.triage.results) {
    tested.push(`  - \`${item.name}\` (${item.class})`);
  }

  const happened: string[] = [
    `**Result: ${result.toUpperCase()}**`,
    "",
    "| Class | Remaining |",
    "| --- | --- |",
    `| REAL | ${counts.REAL} |`,
    `| FLAKY | ${counts.FLAKY} |`,
    `| ORDER_DEPENDENT | ${counts.ORDER_DEPENDENT} |`,
    `| UNREPRODUCIBLE | ${counts.UNREPRODUCIBLE} |`,
    `| INCONCLUSIVE | ${counts.INCONCLUSIVE} |`
  ];

  if (input.tampering.findings.length > 0) {
    happened.push("", "Tampering findings:", "");
    for (const finding of input.tampering.findings) {
      happened.push(
        `- **${finding.severity}** \`${finding.rule}\` at \`${finding.file}:${finding.line}\` — ${finding.evidence}`
      );
    }
  } else {
    happened.push("", "No tampering findings.");
  }

  const unverified: string[] = [];
  for (const item of input.triage.results) {
    if (item.class === "INCONCLUSIVE") {
      unverified.push(
        `- \`${item.name}\`: INCONCLUSIVE because ${item.notRunCount} of ${item.runs.total} runs were skipped/not run (${item.executedRuns} executed). No failure-rate bound is available.`
      );
      continue;
    }
    if (item.upperBound95 === undefined) continue;
    unverified.push(
      `- \`${item.name}\`: no failures observed across ${item.executedRuns} executed runs. upperBound95 = ${item.upperBound95} (95% upper bound, rule of three, 3/executedRuns).`
    );
  }
  if (unverified.length === 0) {
    unverified.push("No zero-failure tests were reported, so no rule-of-three bound applies.");
  }

  const displayQuarantine =
    input.quarantine ??
    nonReal.map((item) => ({
      test: item.name,
      class: item.class,
      evidence: item.errorSignatures,
      timestamp: ""
    }));
  const quarantineLines: string[] = [];
  for (const entry of displayQuarantine) {
    const evidence = entry.evidence.length > 0 ? ` — ${entry.evidence.join("; ")}` : "";
    const stamp = entry.timestamp ? ` (${entry.timestamp})` : "";
    quarantineLines.push(`- \`${entry.test}\` (${entry.class})${stamp}${evidence}`);
  }

  const body = [
    `# ${title}`,
    "",
    summaryParts.join("; ") + ".",
    "",
    "## What was tested",
    "",
    tested.join("\n"),
    "",
    "## What happened",
    "",
    happened.join("\n"),
    "",
    "## What is unverified",
    "",
    unverified.join("\n"),
    "",
    "## Quarantined tests",
    "",
    list(quarantineLines, "None.")
  ].join("\n");

  return {
    result,
    title,
    summary: summaryParts.join("; ") + ".",
    body
  };
}