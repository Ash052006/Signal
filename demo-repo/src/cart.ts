export interface CartItemInput {
  sku: string;
  name: string;
  unitPriceCents: number;
}

export interface CartLine extends CartItemInput {
  quantity: number;
}

function assertQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new Error(`Quantity must be a positive integer, received ${quantity}.`);
  }
}

function assertPrice(unitPriceCents: number): void {
  if (!Number.isInteger(unitPriceCents) || unitPriceCents < 0) {
    throw new Error(`Unit price must be a non-negative integer in cents, received ${unitPriceCents}.`);
  }
}

/** A cart keeps integer cents so money never drifts through float math. */
export class Cart {
  private readonly items: CartLine[] = [];

  add(item: CartItemInput, quantity = 1): void {
    assertQuantity(quantity);
    assertPrice(item.unitPriceCents);

    const existing = this.items.find((line) => line.sku === item.sku);
    if (existing) {
      existing.quantity += quantity;
      return;
    }

    this.items.push({ ...item, quantity });
  }

  remove(sku: string): boolean {
    const index = this.items.findIndex((line) => line.sku === sku);
    if (index === -1) return false;
    this.items.splice(index, 1);
    return true;
  }

  setQuantity(sku: string, quantity: number): void {
    if (quantity <= 0) {
      this.remove(sku);
      return;
    }
    assertQuantity(quantity);

    const line = this.items.find((item) => item.sku === sku);
    if (!line) throw new Error(`Unknown sku "${sku}".`);
    line.quantity = quantity;
  }

  quantityOf(sku: string): number {
    return this.items.find((line) => line.sku === sku)?.quantity ?? 0;
  }

  itemCount(): number {
    return this.items.reduce((total, line) => total + line.quantity, 0);
  }

  subtotalCents(): number {
    return this.items.reduce((total, line) => total + line.unitPriceCents * line.quantity, 0);
  }

  lines(): CartLine[] {
    return this.items.map((line) => ({ ...line }));
  }

  clear(): void {
    this.items.length = 0;
  }
}