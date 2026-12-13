import { describe, expect, it } from "vitest";
import { buildReport } from "../src/report.js";
import type { CheckTamperingFinding } from "../src/check-tampering-types.js";
import type { TriageClass, TriageResult } from "../src/triage-types.js";

function triage(
  name: string,
  kind: TriageClass,
  overrides: Partial<TriageResult> = {}
): TriageResult {
  return {
    name,
    class: kind,
    rIso: kind === "REAL" ? 1 : 0,
    rSuite: kind === "REAL" ? 1 : 0,
    runs: { iso: 5, suite: 5, total: 10 },
    notRunCount: 0,
    executedRuns: 10,
    errorSignatures: [`${name} error`],
    totalSeconds: 1,
    ...overrides
  };
}

function finding(
  severity: CheckTamperingFinding["severity"],
  rule: CheckTamperingFinding["rule"] = "weakened-matcher"
): CheckTamperingFinding {
  return { severity, rule, file: "src/a.test.ts", line: 10, evidence: "evidence" };
}

describe("buildReport", () => {
  it("passes with no failures and no tampering", () => {
    const report = buildReport({ triage: { results: [] }, tampering: { findings: [] } });
    expect(report.result).toBe("pass");
    expect(report.title).toBe("Signal report: pass");
  });

  it("fails when a REAL failure remains", () => {
    const report = buildReport({
      triage: { results: [triage("a", "REAL")] },
      tampering: { findings: [] }
    });
    expect(report.result).toBe("fail");
    expect(report.summary).toContain("1 REAL failure");
  });

  it("fails on HIGH tampering even with no failures", () => {
    const report = buildReport({
      triage: { results: [] },
      tampering: { findings: [finding("HIGH")] }
    });
    expect(report.result).toBe("fail");
    expect(report.summary).toContain("1 HIGH tampering");
  });

  it.each(["FLAKY", "ORDER_DEPENDENT", "UNREPRODUCIBLE"] as const)(
    "is mixed for a remaining %s failure",
    (kind) => {
      const report = buildReport({
        triage: { results: [triage("a", kind)] },
        tampering: { findings: [] }
      });
      expect(report.result).toBe("mixed");
    }
  );

  it("is mixed for an INCONCLUSIVE test and explains the missing evidence", () => {
    const report = buildReport({
      triage: {
        results: [
          triage("a", "INCONCLUSIVE", {
            notRunCount: 3,
            executedRuns: 7,
            upperBound95: undefined
          })
        ]
      },
      tampering: { findings: [] }
    });
    expect(report.result).toBe("mixed");
    expect(report.summary).toContain("INCONCLUSIVE");
    expect(report.body).toContain("INCONCLUSIVE");
    expect(report.body).toContain("No failure-rate bound");
  });

  it("is mixed for MEDIUM tampering with no failures", () => {
    const report = buildReport({
      triage: { results: [] },
      tampering: { findings: [finding("MEDIUM")] }
    });
    expect(report.result).toBe("mixed");
  });

  it("passes with only LOW tampering", () => {
    const report = buildReport({
      triage: { results: [] },
      tampering: { findings: [finding("LOW", "snapshot-changed")] }
    });
    expect(report.result).toBe("pass");
    expect(report.summary).toContain("LOW");
  });

  it("ignores a quarantined REAL failure", () => {
    const report = buildReport({
      triage: { results: [triage("a", "REAL")] },
      tampering: { findings: [] },
      quarantine: [
        { test: "a", class: "REAL", evidence: ["known"], timestamp: "2026-01-01T00:00:00.000Z" }
      ]
    });
    expect(report.result).toBe("pass");
  });

  it("does not let a stale FLAKY quarantine entry hide a REAL failure", () => {
    const report = buildReport({
      triage: { results: [triage("a", "REAL")] },
      tampering: { findings: [] },
      quarantine: [
        { test: "a", class: "FLAKY", evidence: ["old flake"], timestamp: "2026-01-01T00:00:00.000Z" }
      ]
    });
    expect(report.result).toBe("fail");
    expect(report.summary).toContain("1 REAL failure");
  });

  it("includes every required section", () => {
    const report = buildReport({
      triage: {
        results: [
          triage("a", "FLAKY"),
          triage("b", "UNREPRODUCIBLE", { upperBound95: 0.6 })
        ]
      },
      tampering: { findings: [finding("MEDIUM")] }
    });
    expect(report.body).toContain("## What was tested");
    expect(report.body).toContain("## What happened");
    expect(report.body).toContain("## What is unverified");
    expect(report.body).toContain("## Quarantined tests");
    expect(report.body).toContain("upperBound95 = 0.6");
    expect(report.body).toContain("rule of three");
  });

  it("lists explicit quarantine entries", () => {
    const report = buildReport({
      triage: { results: [triage("a", "FLAKY")] },
      tampering: { findings: [] },
      quarantine: [
        {
          test: "a",
          class: "FLAKY",
          evidence: ["Error: one", "Error: two"],
          timestamp: "2026-01-01T00:00:00.000Z"
        }
      ]
    });
    expect(report.body).toContain("`a` (FLAKY)");
    expect(report.body).toContain("2026-01-01T00:00:00.000Z");
    expect(report.result).toBe("pass");
  });

  it("uses a custom title", () => {
    const report = buildReport({
      triage: { results: [] },
      tampering: { findings: [] },
      title: "PR #42"
    });
    expect(report.title).toBe("PR #42");
    expect(report.body.startsWith("# PR #42")).toBe(true);
  });
});