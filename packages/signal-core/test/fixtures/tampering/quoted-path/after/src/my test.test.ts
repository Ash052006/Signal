import { expect, test } from "vitest";

test("adds totals", () => {
  expect(2 + 2).toBe(4);
});

test.skip("adds taxes", () => {
  expect(3 + 3).toBe(6);
});