import { describe, expect, it } from "vitest";
import { buildQuarantinePlan } from "../src/quarantine.js";
import type { QuarantineFile } from "../src/types.js";
import { classification } from "./helpers.js";

const classifications = [
  classification("real", "REAL"),
  classification("flaky", "FLAKY", { confidence: "medium" }),
  classification("order", "ORDER_DEPENDENT"),
  classification("unrepro", "UNREPRODUCIBLE")
];

describe("buildQuarantinePlan", () => {
  it("quarantines every non-REAL classification", () => {
    const plan = buildQuarantinePlan({ classifications });
    expect(plan.entries.map((entry) => entry.name)).toEqual(["flaky", "order", "unrepro"]);
    expect(plan.doNotQuarantine.map((entry) => entry.name)).toEqual(["real"]);
  });

  it("produces sorted, parseable JSON", () => {
    const plan = buildQuarantinePlan({ classifications });
    const parsed = JSON.parse(plan.fileContents) as QuarantineFile;
    expect(parsed.version).toBe(1);
    expect(parsed.entries.map((entry) => entry.testId)).toEqual(
      [...parsed.entries.map((entry) => entry.testId)].sort()
    );
    expect(plan.fileContents.endsWith("\n")).toBe(true);
  });

  it("is deterministic and has no timestamps", () => {
    const first = buildQuarantinePlan({ classifications });
    const second = buildQuarantinePlan({ classifications });
    expect(first).toEqual(second);
    expect(first.fileContents).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it("keeps existing entries that did not appear in this run", () => {
    const existing: QuarantineFile = {
      version: 1,
      entries: [
        {
          testId: "src/old.test.ts::old",
          name: "old",
          classification: "FLAKY",
          reason: "known flaky",
          confidence: "medium"
        }
      ]
    };
    const plan = buildQuarantinePlan({ classifications, existing });
    expect(plan.entries.some((entry) => entry.testId === "src/old.test.ts::old")).toBe(true);
    expect(plan.notes.join(" ")).toContain("Kept 1 existing");
  });

  it("drops an existing entry that is now REAL", () => {
    const existing: QuarantineFile = {
      version: 1,
      entries: [
        {
          testId: classifications[0]?.testId ?? "",
          name: "real",
          classification: "FLAKY",
          reason: "old",
          confidence: "low"
        }
      ]
    };
    const plan = buildQuarantinePlan({ classifications, existing });
    expect(plan.entries.some((entry) => entry.name === "real")).toBe(false);
    expect(plan.notes.join(" ")).toContain("REAL and was removed");
  });

  it("ignores a stale REAL entry in the existing registry", () => {
    const existing: QuarantineFile = {
      version: 1,
      entries: [
        {
          testId: "src/old.test.ts::old",
          name: "old",
          classification: "REAL",
          reason: "should never be quarantined",
          confidence: "high"
        }
      ]
    };
    const plan = buildQuarantinePlan({ classifications, existing });
    expect(plan.entries.some((entry) => entry.testId === "src/old.test.ts::old")).toBe(false);
  });

  it("warns when high-severity tampering is present", () => {
    const plan = buildQuarantinePlan({
      classifications,
      tampering: [
        {
          ruleId: "skip-or-focus-added",
          severity: "high",
          category: "test",
          file: "src/a.test.ts",
          summary: "skip added",
          evidence: "test.skip"
        }
      ]
    });
    expect(plan.notes.join(" ")).toContain("Quarantine does not excuse tampering");
  });

  it("always includes the advisory note", () => {
    expect(buildQuarantinePlan({ classifications }).notes.join(" ")).toContain("advisory");
  });
});
