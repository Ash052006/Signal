import { describe, expect, test } from "vitest";
import {
  couponRegistrySize,
  discountCents,
  formatMoney,
  registerCoupon,
  shippingCents,
  taxCents,
} from "../src/pricing";
import { assertStable } from "../support/flake";

describe("pricing", () => {
  test("applies a percentage coupon", () => {
    expect(discountCents(2500, "SAVE10")).toBe(250);
  });

  test("ignores an unknown coupon", () => {
    expect(discountCents(2500, "NOPE")).toBe(0);
    expect(discountCents(2500, undefined)).toBe(0);
  });

  test("enforces the coupon minimum subtotal", () => {
    expect(discountCents(9_999, "BIG20")).toBe(0);
    expect(discountCents(10_000, "BIG20")).toBe(2_000);
  });

  test("rounds the discount to the nearest cent", () => {
    expect(discountCents(1_999, "SAVE10")).toBe(200);
  });

  test("applies California tax", () => {
    assertStable("applies California tax", 0.3, () => {
      expect(taxCents(10_000, "us-ca")).toBe(850);
    });
  });

  test("applies EU tax", () => {
    expect(taxCents(10_000, "eu")).toBe(2_000);
  });

  test("rejects an unknown region", () => {
    // @ts-expect-error deliberately invalid region
    expect(() => taxCents(1_000, "mars")).toThrow(/Unknown region/);
  });

  test("ships free above the threshold", () => {
    expect(shippingCents(5_000)).toBe(0);
  });

  test("charges flat shipping below the threshold", () => {
    expect(shippingCents(4_999)).toBe(599);
  });

  test("registers a new coupon", () => {
    registerCoupon({ code: "SPRING15", percentOff: 15, minSubtotalCents: 0 });
    expect(discountCents(1_000, "SPRING15")).toBe(150);
  });

  test("starts with only the built-in coupons", () => {
    expect(couponRegistrySize()).toBe(2);
  });

  test("formats money", () => {
    assertStable("formats money", 0.25, () => {
      expect(formatMoney(1_999)).toBe("$19.99");
      expect(formatMoney(5)).toBe("$0.05");
    });
  });
});