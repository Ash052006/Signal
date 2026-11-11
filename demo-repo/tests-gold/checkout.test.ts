import { describe, expect, test } from "vitest";
import { backoffDelayMs, checkout, withRetry } from "../src/checkout";
import { assertStableAsync } from "../support/flake";

function recorder(): { delays: number[]; sleep: (ms: number) => Promise<void> } {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms);
    }
  };
}

describe("withRetry", () => {
  test("returns the first success", async () => {
    await assertStableAsync("returns the first success", 0.3, async () => {
      const { sleep } = recorder();
      const value = await withRetry(async () => "ok", { attempts: 3, baseDelayMs: 10, sleep });
      expect(value).toBe("ok");
    });
  });

  test("retries until the operation succeeds", async () => {
    const { delays, sleep } = recorder();
    let calls = 0;
    const value = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error(`transient ${calls}`);
        return "ok";
      },
      { attempts: 3, baseDelayMs: 100, sleep }
    );
    expect(value).toBe("ok");
    expect(calls).toBe(3);
    expect(delays).toEqual([100, 200]);
  });

  test("throws after exhausting every attempt", async () => {
    const { delays, sleep } = recorder();
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw new Error("always down");
        },
        { attempts: 3, baseDelayMs: 100, sleep }
      )
    ).rejects.toThrow(/always down/);
    expect(calls).toBe(3);
    expect(delays).toHaveLength(2);
  });

  test("backs off exponentially", () => {
    expect([1, 2, 3, 4].map((attempt) => backoffDelayMs(attempt, 100))).toEqual([
      100, 200, 400, 800
    ]);
  });

  test("caps the backoff delay", () => {
    expect(backoffDelayMs(10, 100, 1_000)).toBe(1_000);
  });
});

describe("checkout", () => {
  test("pays on the first successful charge", async () => {
    const { delays, sleep } = recorder();
    const result = await checkout(async () => ({ ok: true }), { sleep });
    expect(result).toEqual({ status: "paid", attempts: 1, delays });
  });

  test("declines without retrying", async () => {
    const { delays, sleep } = recorder();
    let calls = 0;
    const result = await checkout(
      async () => {
        calls += 1;
        return { ok: false, reason: "declined" };
      },
      { sleep }
    );
    expect(result.status).toBe("declined");
    expect(calls).toBe(1);
    expect(delays).toEqual([]);
  });

  test("retries transient failures", async () => {
    const { delays, sleep } = recorder();
    let calls = 0;
    const result = await checkout(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("gateway timeout");
        return { ok: true };
      },
      { sleep, baseDelayMs: 10 }
    );
    expect(result.status).toBe("paid");
    expect(calls).toBe(3);
    expect(delays).toEqual([10, 20]);
  });

  test("reports failure after exhaustion", async () => {
    const { sleep } = recorder();
    const result = await checkout(
      async () => {
        throw new Error("gateway timeout");
      },
      { sleep, attempts: 3 }
    );
    expect(result.status).toBe("failed");
  });
});