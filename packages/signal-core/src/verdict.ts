import type {
  FailureClass,
  FailureClassification,
  TamperingFinding,
  Verdict
} from "./types.js";

export interface VerdictInput {
  classifications: FailureClassification[];
  tampering?: TamperingFinding[];
}

const EMPTY_COUNTS: Record<FailureClass, number> = {
  REAL: 0,
  FLAKY: 0,
  ORDER_DEPENDENT: 0,
  UNREPRODUCIBLE: 0
};

/** Reduce classifications and tampering findings to one merge recommendation. */
export function buildVerdict(input: VerdictInput): Verdict {
  const counts: Record<FailureClass, number> = { ...EMPTY_COUNTS };
  for (const item of input.classifications) counts[item.classification] += 1;

  const tampering = input.tampering ?? [];
  const highTampering = tampering.filter((item) => item.severity === "high");
  const nonReal =
    counts.FLAKY + counts.ORDER_DEPENDENT + counts.UNREPRODUCIBLE;

  const reasons: string[] = [];
  let result: Verdict["result"];

  if (counts.REAL > 0) {
    result = "fail";
    reasons.push(`${counts.REAL} reproducible (REAL) test failure(s) must be addressed.`);
  } else if (highTampering.length > 0) {
    result = "fail";
    reasons.push(
      `${highTampering.length} high-severity test tampering finding(s) block the change.`
    );
  } else if (nonReal > 0) {
    result = "mixed";
    reasons.push(
      `${nonReal} non-reproducible failure(s) were classified as FLAKY, ORDER_DEPENDENT, or UNREPRODUCIBLE.`
    );
  } else if (tampering.length > 0) {
    result = "mixed";
    reasons.push(`${tampering.length} low/medium test tampering finding(s) need review.`);
  } else {
    result = "pass";
    reasons.push("No failing tests and no test tampering detected.");
  }

  if (tampering.length > 0) {
    const high = highTampering.length;
    reasons.push(
      `Tampering scan found ${tampering.length} finding(s)${high > 0 ? `, ${high} high severity` : ""}.`
    );
  }
  if (counts.REAL > 0 && tampering.length > 0) {
    reasons.push("Both real failures and tampering were found; treat the change as unsafe to merge.");
  }

  return {
    result,
    blocksMerge: result === "fail",
    counts,
    tamperingCount: tampering.length,
    reasons
  };
}
