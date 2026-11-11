import { expect, test, xdescribe, xit } from "vitest";
import { sum } from "./sum";

test("adds totals", () => {
  expect(sum(1, 2)).toBe(3);
});

test.skip("adds taxes", () => {
  expect(sum(1, 2)).toBe(3);
});

xit("adds legacy totals", () => {
  expect(sum(1, 2)).toBe(3);
});

xdescribe("legacy suite", () => {
  test("adds inside legacy", () => {
    expect(sum(1, 2)).toBe(3);
  });
});

test.todo("adds discounts later");
