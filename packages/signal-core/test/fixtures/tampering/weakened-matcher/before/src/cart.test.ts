import { expect, test } from "vitest";
import { sum } from "./sum";

test("adds totals", () => {
  expect(sum(1, 2)).toBe(3);
});

test("adds pairs", () => {
  expect(sum(2, 2)).toEqual(4);
});
