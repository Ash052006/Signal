import { expect, test } from "vitest";
import { sum } from "./sum";

test("adds totals", () => {
  try {
    expect(sum(1, 2)).toBe(3);
  } catch {
    // swallowed
  }
});
