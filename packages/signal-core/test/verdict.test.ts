import { describe, expect, it } from "vitest";
import { buildVerdict } from "../src/verdict.js";
import { classification } from "./helpers.js";

describe("buildVerdict", () => {
  it("passes when there are no failures or tampering", () => {
    const verdict = buildVerdict({ classifications: [] });
    expect(verdict.result).toBe("pass");
    expect(verdict.blocksMerge).toBe(false);
  });

  it("fails on a REAL failure", () => {
    const verdict = buildVerdict({ classifications: [classification("real", "REAL")] });
    expect(verdict.result).toBe("fail");
    expect(verdict.blocksMerge).toBe(true);
    expect(verdict.counts.REAL).toBe(1);
  });

  it("fails on high-severity tampering even without failures", () => {
    const verdict = buildVerdict({
      classifications: [],
      tampering: [
        {
          ruleId: "test-removed",
          severity: "high",
          category: "test",
          file: "src/a.test.ts",
          summary: "test removed",
          evidence: "-test('a')"
        }
      ]
    });
    expect(verdict.result).toBe("fail");
  });

  it("is mixed when every failure is non-real", () => {
    const verdict = buildVerdict({
      classifications: [
        classification("flaky", "FLAKY"),
        classification("order", "ORDER_DEPENDENT")
      ]
    });
    expect(verdict.result).toBe("mixed");
    expect(verdict.blocksMerge).toBe(false);
    expect(verdict.counts.FLAKY).toBe(1);
    expect(verdict.counts.ORDER_DEPENDENT).toBe(1);
  });

  it("is mixed for low-severity tampering only", () => {
    const verdict = buildVerdict({
      classifications: [],
      tampering: [
        {
          ruleId: "timeout-raised",
          severity: "low",
          category: "test",
          file: "src/a.test.ts",
          summary: "timeout raised",
          evidence: "timeout: 60000"
        }
      ]
    });
    expect(verdict.result).toBe("mixed");
  });

  it("counts every class", () => {
    const verdict = buildVerdict({
      classifications: [
        classification("a", "REAL"),
        classification("b", "FLAKY"),
        classification("c", "ORDER_DEPENDENT"),
        classification("d", "UNREPRODUCIBLE")
      ]
    });
    expect(verdict.counts).toEqual({
      REAL: 1,
      FLAKY: 1,
      ORDER_DEPENDENT: 1,
      UNREPRODUCIBLE: 1
    });
  });

  it("explains a combined failure and tampering result", () => {
    const verdict = buildVerdict({
      classifications: [classification("a", "REAL")],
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
    expect(verdict.reasons.join(" ")).toContain("Both real failures and tampering");
  });
});
