export interface RetryOptions {
  /** Total attempts, including the first one. */
  attempts: number;
  baseDelayMs: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  shouldRetry?: (error: unknown) => boolean;
}

export interface ChargeResult {
  ok: boolean;
  reason?: string;
}

export interface CheckoutResult {
  status: "paid" | "declined" | "failed";
  attempts: number;
  delays: number[];
}

/** Delay before attempt N+1: grows from baseDelayMs, capped at maxDelayMs. */
export function backoffDelayMs(attempt: number, baseDelayMs: number, maxDelayMs = Infinity): number {
  if (attempt < 1) throw new Error("attempt must be >= 1");
  return Math.min(baseDelayMs * attempt, maxDelayMs);
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function withRetry<T>(operation: () => Promise<T>, options: RetryOptions): Promise<T> {
  const { attempts, baseDelayMs, maxDelayMs = Infinity, sleep = defaultSleep } = options;
  const shouldRetry = options.shouldRetry ?? (() => true);
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new Error("attempts must be a positive integer");
  }

  let lastError: unknown;

  // Treat `attempts` as the number of retries after the first try.
  const maxAttempts = attempts + 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!shouldRetry(error) || attempt === maxAttempts) break;
      await sleep(backoffDelayMs(attempt, baseDelayMs, maxDelayMs));
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Operation failed after ${attempts} attempts.`);
}

class NonRetryableChargeError extends Error {
  constructor(readonly reason: string) {
    super(`Charge declined: ${reason}`);
    this.name = "NonRetryableChargeError";
  }
}

/** Charge a card, retrying only transient failures. */
export async function checkout(
  charge: () => Promise<ChargeResult>,
  options: { attempts?: number; baseDelayMs?: number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<CheckoutResult> {
  const delays: number[] = [];
  const attempts = options.attempts ?? 3;
  const sleep = options.sleep ?? defaultSleep;

  try {
    await withRetry(
      async () => {
        const result = await charge();
        if (!result.ok) throw new NonRetryableChargeError(result.reason ?? "unknown");
        return result;
      },
      {
        attempts,
        baseDelayMs: options.baseDelayMs ?? 10,
        sleep: async (ms) => {
          delays.push(ms);
          await sleep(ms);
        },
        shouldRetry: (error) => !(error instanceof NonRetryableChargeError)
      }
    );
    return { status: "paid", attempts: delays.length + 1, delays };
  } catch (error) {
    if (error instanceof NonRetryableChargeError) {
      return { status: "declined", attempts: 1, delays };
    }
    return { status: "failed", attempts: delays.length + 1, delays };
  }
}