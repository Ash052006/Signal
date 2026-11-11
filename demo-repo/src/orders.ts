import type { Cart, CartLine } from "./cart";
import { discountCents, shippingCents, taxCents } from "./pricing";
import type { Region } from "./pricing";

export type OrderStatus = "pending" | "paid" | "shipped" | "cancelled";

export interface Order {
  id: string;
  lines: CartLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  shippingCents: number;
  totalCents: number;
  status: OrderStatus;
}

export interface CreateOrderOptions {
  couponCode?: string;
  region: Region;
}

export class OrderService {
  private readonly orders = new Map<string, Order>();
  private nextId = 1;

  create(cart: Cart, options: CreateOrderOptions): Order {
    const lines = cart.lines();
    if (lines.length === 0) throw new Error("Cannot create an order from an empty cart.");

    const subtotal = cart.subtotalCents();
    const discount = discountCents(subtotal, options.couponCode);
    const taxable = subtotal - discount;
    const tax = taxCents(taxable, options.region);
    const shipping = shippingCents(taxable);

    const order: Order = {
      id: `ord_${this.nextId}`,
      lines,
      subtotalCents: subtotal,
      discountCents: discount,
      taxCents: tax,
      shippingCents: shipping,
      totalCents: taxable + tax + shipping,
      status: "pending"
    };

    this.nextId += 1;
    this.orders.set(order.id, order);
    return { ...order, lines: order.lines.map((line) => ({ ...line })) };
  }

  get(id: string): Order | undefined {
    const order = this.orders.get(id);
    return order ? { ...order, lines: order.lines.map((line) => ({ ...line })) } : undefined;
  }

  pay(id: string): Order {
    const order = this.require(id);
    if (order.status !== "pending") {
      throw new Error(`Order ${id} cannot be paid from status "${order.status}".`);
    }
    order.status = "paid";
    return { ...order };
  }

  ship(id: string): Order {
    const order = this.require(id);
    if (order.status !== "paid") {
      throw new Error(`Order ${id} cannot ship from status "${order.status}".`);
    }
    order.status = "shipped";
    return { ...order };
  }

  cancel(id: string): Order {
    const order = this.require(id);
    if (order.status === "shipped" || order.status === "cancelled") {
      throw new Error(`Order ${id} cannot be cancelled from status "${order.status}".`);
    }
    order.status = "cancelled";
    return { ...order };
  }

  list(): Order[] {
    return [...this.orders.values()].map((order) => ({ ...order }));
  }

  private require(id: string): Order {
    const order = this.orders.get(id);
    if (!order) throw new Error(`Unknown order "${id}".`);
    return order;
  }
}