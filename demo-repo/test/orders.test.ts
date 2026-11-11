import { beforeEach, describe, expect, test } from "vitest";
import { Cart } from "../src/cart";
import { OrderService } from "../src/orders";
import { assertStable } from "../support/flake";

const APPLE = { sku: "apple", name: "Apple", unitPriceCents: 50 };
const BREAD = { sku: "bread", name: "Bread", unitPriceCents: 349 };

function filledCart(): Cart {
  const cart = new Cart();
  cart.add(APPLE, 2);
  cart.add(BREAD, 1);
  return cart;
}

describe("OrderService", () => {
  let service: OrderService;

  beforeEach(() => {
    service = new OrderService();
  });

  test("creates an order from a cart", () => {
    const order = service.create(filledCart(), { region: "us-or" });
    expect(order.id).toBe("ord_1");
    expect(order.status).toBe("pending");
    expect(order.subtotalCents).toBe(2 * 50 + 349);
    expect(order.discountCents).toBe(0);
    expect(order.taxCents).toBe(0);
    expect(order.shippingCents).toBe(599);
    expect(order.totalCents).toBe(449 + 599);
  });

  test("rejects an empty cart", () => {
    expect(() => service.create(new Cart(), { region: "us-or" })).toThrow(/empty cart/);
  });

  test("gets an order by id", () => {
    const created = service.create(filledCart(), { region: "us-or" });
    expect(service.get(created.id)?.id).toBe(created.id);
    expect(service.get("ord_404")).toBeUndefined();
  });

  test("pays a pending order", () => {
    const order = service.create(filledCart(), { region: "us-or" });
    expect(service.pay(order.id).status).toBe("paid");
  });

  test("refuses to pay twice", () => {
    const order = service.create(filledCart(), { region: "us-or" });
    service.pay(order.id);
    expect(() => service.pay(order.id)).toThrow(/cannot be paid/);
  });

  test("ships a paid order", () => {
    const order = service.create(filledCart(), { region: "us-or" });
    service.pay(order.id);
    expect(service.ship(order.id).status).toBe("shipped");
  });

  test("refuses to ship a pending order", () => {
    const order = service.create(filledCart(), { region: "us-or" });
    expect(() => service.ship(order.id)).toThrow(/cannot ship/);
  });

  test("cancels a pending order", () => {
    const order = service.create(filledCart(), { region: "us-or" });
    expect(service.cancel(order.id).status).toBe("cancelled");
  });

  test("lists orders in creation order", () => {
    assertStable("lists orders in creation order", 0.4, () => {
      service.create(filledCart(), { region: "us-or" });
      service.create(filledCart(), { region: "us-ca" });
      expect(service.list().map((order) => order.id)).toEqual(["ord_1", "ord_2"]);
    });
  });
});