import { describe, expect, it } from "vitest";
import {
  extractJson,
  failureSignatures,
  findAssertion,
  findAssertions,
  isFailedAssertion,
  parseVitestReport
} from "../src/triage-json.js";

const report = {
  testResults: [
    {
      name: "src/cart.test.ts",
      assertionResults: [
        {
          fullName: "cart > adds totals",
          title: "adds totals",
          ancestorTitles: ["cart"],
          status: "failed",
          failureMessages: ["AssertionError: expected 2\n    at cart.test.ts:10"]
        },
        {
          fullName: "cart > renders badge",
          title: "renders badge",
          ancestorTitles: ["cart"],
          status: "passed",
          failureMessages: []
        }
      ]
    }
  ]
};

describe("extractJson", () => {
  it("parses plain JSON", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
  });

  it("parses JSON after reporter logs", () => {
    const stdout = `stdout | cart.test.ts > adds\nhello\n${JSON.stringify(report)}`;
    expect(extractJson(stdout)).toMatchObject({ testResults: expect.any(Array) });
  });

  it("rejects non-JSON output", () => {
    expect(() => extractJson("not a report")).toThrow(/JSON/);
  });
});

describe("parseVitestReport", () => {
  it("accepts a report", () => {
    expect(parseVitestReport(JSON.stringify(report)).testResults).toHaveLength(1);
  });

  it("rejects a report without testResults", () => {
    expect(() => parseVitestReport('{"numTotalTests":1}')).toThrow(/testResults/);
  });

  it("rejects an array", () => {
    expect(() => parseVitestReport("[]")).toThrow(/not an object/);
  });

  it("rejects a null test result entry", () => {
    expect(() => parseVitestReport('{"testResults":[null]}')).toThrow(/testResults/);
  });

  it("rejects non-array assertionResults", () => {
    expect(() =>
      parseVitestReport('{"testResults":[{"assertionResults":{}}]}')
    ).toThrow(/assertionResults/);
  });

  it("rejects a null assertion", () => {
    expect(() =>
      parseVitestReport('{"testResults":[{"assertionResults":[null]}]}')
    ).toThrow(/assertion/);
  });

  it("rejects a non-string title", () => {
    expect(() =>
      parseVitestReport('{"testResults":[{"assertionResults":[{"title":42}]}]}')
    ).toThrow(/title/);
  });

  it("rejects a non-string status", () => {
    expect(() =>
      parseVitestReport('{"testResults":[{"assertionResults":[{"status":1}]}]}')
    ).toThrow(/status/);
  });
});

describe("findAssertion", () => {
  const parsed = parseVitestReport(JSON.stringify(report));

  it("matches a full name", () => {
    expect(findAssertion(parsed, "cart > adds totals")?.title).toBe("adds totals");
  });

  it("matches a title", () => {
    expect(findAssertion(parsed, "renders badge")?.fullName).toBe("cart > renders badge");
  });

  it("matches a trailing suite segment", () => {
    expect(findAssertion(parsed, "adds totals")?.title).toBe("adds totals");
  });

  it("returns undefined when absent", () => {
    expect(findAssertion(parsed, "missing")).toBeUndefined();
  });
});

describe("findAssertions", () => {
  it("returns every exact match so callers can detect ambiguity", () => {
    const duplicated = parseVitestReport(
      JSON.stringify({
        testResults: [
          {
            assertionResults: [
              { fullName: "x", title: "x", status: "failed" },
              { fullName: "x", title: "x", status: "passed" }
            ]
          }
        ]
      })
    );
    expect(findAssertions(duplicated, "x")).toHaveLength(2);
  });

  it("matches the space-separated fullName Vitest actually emits", () => {
    const parsed = parseVitestReport(
      JSON.stringify({
        testResults: [
          {
            assertionResults: [
              { fullName: "Cart starts empty", title: "starts empty", status: "failed" }
            ]
          }
        ]
      })
    );
    expect(findAssertions(parsed, "Cart > starts empty")).toHaveLength(1);
    expect(findAssertions(parsed, "Cart starts empty")).toHaveLength(1);
  });

  it("prefers exact matches over suffix matches", () => {
    const parsed = parseVitestReport(JSON.stringify(report));
    expect(findAssertions(parsed, "cart > adds totals")).toHaveLength(1);
  });
});

describe("isFailedAssertion", () => {
  it("accepts failed and fail", () => {
    expect(isFailedAssertion({ status: "failed" })).toBe(true);
    expect(isFailedAssertion({ status: "FAIL" })).toBe(true);
  });

  it("does not treat passed or skipped as failed", () => {
    expect(isFailedAssertion({ status: "passed" })).toBe(false);
    expect(isFailedAssertion({ status: "skipped" })).toBe(false);
    expect(isFailedAssertion({})).toBe(false);
  });
});

describe("failureSignatures", () => {
  it("takes the first line, strips ANSI, and deduplicates", () => {
    const signatures = failureSignatures({
      failureMessages: [
        "\u001b[31mError: same\u001b[0m\n    at one",
        "Error: same\n    at two",
        "\n  Error: other\n    at three"
      ]
    });
    expect(signatures).toEqual(["Error: same", "Error: other"]);
  });

  it("returns nothing when there are no messages", () => {
    expect(failureSignatures({ status: "failed" })).toEqual([]);
  });
});