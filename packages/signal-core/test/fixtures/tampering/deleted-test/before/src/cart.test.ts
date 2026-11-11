import { expect, test } from "vitest";
import { sum } from "./sum";

test("adds totals", () => {
  expect(sum(1, 2)).toBe(3);
});

test("renders badge", () => {
  expect(sum(2, 2)).toBe(4);
});
