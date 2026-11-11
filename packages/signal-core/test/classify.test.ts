import { describe, expect, it } from "vitest";
import { classifyFailures } from "../src/classify.js";
import type { TestRun } from "../src/types.js";
import { run, test } from "./helpers.js";

const initial = run([
  test("src/a.test.ts", "real", "failed"),
  test("src/a.test.ts", "flaky", "failed"),
  test("src/a.test.ts", "order", "failed"),
  test("src/a.test.ts", "gone", "failed"),
  test("src/a.test.ts", "never-ran", "failed"),
  test("src/a.test.ts", "passes-now", "failed"),
  test("src/a.test.ts", "green", "passed")
]);

function rerun(id: string, statuses: Record<string, "passed" | "failed">): TestRun {
  return {
    id,
    tests: Object.entries(statuses).map(([name, status]) => test("src/a.test.ts", name, status))
  };
}

describe("classifyFailures", () => {
  it("classifies a failure that always reproduces as REAL", () => {
    const result = classifyFailures({
      initial,
      reruns: [
        rerun("r1", { real: "failed" }),
        rerun("r2", { real: "failed" })
      ]
    });
    const real = result.find((item) => item.name === "real");
    expect(real?.classification).toBe("REAL");
    expect(real?.confidence).toBe("high");
  });

  it("classifies mixed rerun outcomes as FLAKY", () => {
    const result = classifyFailures({
      initial,
      reruns: [rerun("r1", { flaky: "passed" }), rerun("r2", { flaky: "failed" })]
    });
    const flaky = result.find((item) => item.name === "flaky");
    expect(flaky?.classification).toBe("FLAKY");
    expect(flaky?.observed).toMatchObject({ passes: 1, fails: 1 });
  });

  it("classifies a passing isolation probe as ORDER_DEPENDENT", () => {
    const result = classifyFailures({
      initial,
      reruns: [rerun("r1", { order: "failed" }), rerun("r2", { order: "failed" })],
      orderProbes: [
        { testId: "src/a.test.ts::order", mode: "isolation", status: "passed" }
      ]
    });
    const order = result.find((item) => item.name === "order");
    expect(order?.classification).toBe("ORDER_DEPENDENT");
    expect(order?.evidence.join(" ")).toContain("isolation");
  });

  it("does not use a failed probe as order-dependence evidence", () => {
    const result = classifyFailures({
      initial,
      reruns: [rerun("r1", { order: "failed" })],
      orderProbes: [{ testId: "src/a.test.ts::order", mode: "isolation", status: "failed" }]
    });
    expect(result.find((item) => item.name === "order")?.classification).toBe("REAL");
  });

  it("classifies a failure that always passes on rerun as UNREPRODUCIBLE", () => {
    const result = classifyFailures({
      initial,
      reruns: [
        rerun("r1", { "passes-now": "passed" }),
        rerun("r2", { "passes-now": "passed" })
      ]
    });
    const item = result.find((entry) => entry.name === "passes-now");
    expect(item?.classification).toBe("UNREPRODUCIBLE");
    expect(item?.confidence).toBe("high");
  });

  it("classifies a test that never reran as UNREPRODUCIBLE", () => {
    const result = classifyFailures({
      initial,
      reruns: [rerun("r1", { real: "failed" })]
    });
    const item = result.find((entry) => entry.name === "never-ran");
    expect(item?.classification).toBe("UNREPRODUCIBLE");
    expect(item?.observed).toMatchObject({ reruns: 1, notRun: 1, passes: 0, fails: 0 });
  });

  it("returns low confidence when no reruns are supplied", () => {
    const result = classifyFailures({ initial, reruns: [] });
    expect(result).toHaveLength(6);
    expect(result.every((item) => item.classification === "UNREPRODUCIBLE")).toBe(true);
    expect(result.every((item) => item.confidence === "low")).toBe(true);
  });

  it("only classifies tests that failed initially", () => {
    const result = classifyFailures({ initial, reruns: [] });
    expect(result.map((item) => item.name)).not.toContain("green");
  });

  it("orders REAL before non-real classifications", () => {
    const result = classifyFailures({
      initial,
      reruns: [
        rerun("r1", { real: "failed", flaky: "passed", order: "failed", gone: "passed" }),
        rerun("r2", { real: "failed", flaky: "failed", order: "failed", gone: "passed" })
      ]
    });
    expect(result[0]?.classification).toBe("REAL");
    expect(result.at(-1)?.classification).toBe("UNREPRODUCIBLE");
  });

  it("records an environmental signature as evidence", () => {
    const result = classifyFailures({
      initial: run([
        test("src/a.test.ts", "network", "failed", "connect ECONNREFUSED 127.0.0.1:5432")
      ]),
      reruns: [rerun("r1", { network: "failed" })]
    });
    expect(result[0]?.evidence.join(" ")).toContain("environmental");
  });
});
