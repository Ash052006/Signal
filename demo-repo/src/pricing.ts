export interface Coupon {
  code: string;
  percentOff: number;
  minSubtotalCents: number;
}

export type Region = "us-ca" | "us-or" | "eu";

const BASE_COUPONS: Coupon[] = [
  { code: "SAVE10", percentOff: 10, minSubtotalCents: 0 },
  { code: "BIG20", percentOff: 20, minSubtotalCents: 10_000 }
];

/**
 * Module-level coupon registry. `registerCoupon` mutates it, which is why two
 * tests in this file share state and only pass in a predictable order.
 */
const registry = new Map<string, Coupon>(BASE_COUPONS.map((coupon) => [coupon.code, coupon]));

export function registerCoupon(coupon: Coupon): void {
  registry.set(coupon.code, coupon);
}

export function couponRegistrySize(): number {
  return registry.size;
}

export function lookupCoupon(code: string): Coupon | undefined {
  return registry.get(code.toUpperCase());
}

export function discountCents(subtotalCents: number, code: string | undefined): number {
  if (!code) return 0;
  const coupon = lookupCoupon(code);
  if (!coupon) return 0;
  if (subtotalCents < coupon.minSubtotalCents) return 0;

  return Math.floor((subtotalCents * coupon.percentOff) / 100);
}

const TAX_RATES: Record<Region, number> = {
  "us-ca": 0.085,
  "us-or": 0,
  eu: 0.2
};

export function taxCents(taxableCents: number, region: Region): number {
  const rate = TAX_RATES[region];
  if (rate === undefined) throw new Error(`Unknown region "${region}".`);
  return Math.round(taxableCents * rate);
}

export function shippingCents(taxableCents: number): number {
  return taxableCents >= 5000 ? 0 : 599;
}

export function totalCents(
  subtotalCents: number,
  code: string | undefined,
  region: Region
): number {
  const discount = discountCents(subtotalCents, code);
  const taxable = subtotalCents - discount;
  return taxable + taxCents(taxable, region) + shippingCents(taxable);
}

export function formatMoney(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  return `${sign}$${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}