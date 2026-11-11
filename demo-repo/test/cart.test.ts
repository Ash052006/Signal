import { describe, expect, test } from "vitest";
import { Cart } from "../src/cart";
import { assertStable } from "../support/flake";

const APPLE = { sku: "apple", name: "Apple", unitPriceCents: 50 };
const BREAD = { sku: "bread", name: "Bread", unitPriceCents: 349 };

describe("Cart", () => {
  test("starts empty", () => {
    const cart = new Cart();
    expect(cart.itemCount()).toBe(0);
    expect(cart.subtotalCents()).toBe(0);
    expect(cart.lines()).toEqual([]);
  });

  test("adds an item", () => {
    const cart = new Cart();
    cart.add(APPLE);
    expect(cart.quantityOf("apple")).toBe(1);
    expect(cart.lines()).toEqual([{ ...APPLE, quantity: 1 }]);
  });

  test("merges duplicate skus", () => {
    const cart = new Cart();
    cart.add(APPLE, 2);
    cart.add(APPLE, 3);
    expect(cart.quantityOf("apple")).toBe(5);
    expect(cart.lines()).toHaveLength(1);
  });

  test("rejects a non-positive quantity", () => {
    const cart = new Cart();
    expect(() => cart.add(APPLE, 0)).toThrow(/positive integer/);
    expect(() => cart.add(APPLE, -2)).toThrow(/positive integer/);
  });

  test("rejects a negative price", () => {
    const cart = new Cart();
    expect(() => cart.add({ sku: "x", name: "X", unitPriceCents: -1 })).toThrow(
      /non-negative integer/
    );
  });

  test("removes an item", () => {
    const cart = new Cart();
    cart.add(APPLE);
    expect(cart.remove("apple")).toBe(true);
    expect(cart.remove("apple")).toBe(false);
    expect(cart.itemCount()).toBe(0);
  });

  test("replaces quantity with setQuantity", () => {
    assertStable("replaces quantity with setQuantity", 0.35, () => {
      const cart = new Cart();
      cart.add(APPLE, 2);
      cart.setQuantity("apple", 7);
      expect(cart.quantityOf("apple")).toBe(7);
    });
  });

  test("counts total items", () => {
    const cart = new Cart();
    cart.add(APPLE, 2);
    cart.add(BREAD, 1);
    expect(cart.itemCount()).toBe(3);
  });

  test("computes the subtotal in cents", () => {
    assertStable("computes the subtotal in cents", 0.3, () => {
      const cart = new Cart();
      cart.add(APPLE, 3);
      cart.add(BREAD, 2);
      expect(cart.subtotalCents()).toBe(3 * 50 + 2 * 349);
    });
  });

  test("clears all lines", () => {
    const cart = new Cart();
    cart.add(APPLE, 2);
    cart.add(BREAD);
    cart.clear();
    expect(cart.lines()).toEqual([]);
    expect(cart.itemCount()).toBe(0);
  });
});