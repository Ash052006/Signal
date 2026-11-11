import { expect, test } from "vitest";
import { sum } from "./sum";

test("adds two numbers", () => {
  expect(sum(1, 2)).toEqual(3);
});

test("subtracts numbers", () => {
  expect(sum(5, 2)).toBe(3);
});
