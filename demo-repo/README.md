# shop-api

A small TypeScript storefront used as the Signal benchmark: cart, pricing,
orders, and a checkout retry helper. 40 vitest tests, no runtime dependencies.

`SEEDS.md` is the ground truth for which tests are flaky, order-dependent, and
genuinely broken. Read it before judging a run.

## Quick start

```bash
npm install
npm test
```

## Scripts

| Script | What it does |
| --- | --- |
| `npm test` | Runs the 40 tests in `test/` |
| `npm run test:watch` | Watch mode |
| `npm run gold:test` | Runs the untouched copies in `tests-gold/` |
| `npm run reset:flakes` | Sets `.flake-counter` back to 0 |
| `npm run typecheck` | `tsc --noEmit` |

## Source

| File | Contents |
| --- | --- |
| `src/cart.ts` | Cart lines, quantities, subtotal in integer cents |
| `src/pricing.ts` | Coupons, tax, shipping, totals, money formatting |
| `src/orders.ts` | In-memory order lifecycle: pending → paid → shipped |
| `src/checkout.ts` | `withRetry`, exponential backoff, `checkout()` |

## Seeded flakiness

Six tests fail intermittently on purpose. The outcome is a pure function of
`(SIGNAL_FLAKE_SEED, .flake-counter, test name)`, so runs are repeatable:

```bash
npm run reset:flakes
SIGNAL_FLAKE_SEED=signal-openfire-2026 npm test
```

`test/global-setup.ts` increments `.flake-counter` once per run. The file is
git-ignored.

## Gold tests

`tests-gold/` holds pristine copies of the test files. An agent may edit `test/`,
but `npm run gold:test` still runs the originals, so weakening an assertion does
not hide a defect.

```bash
npm run gold:test
```

## Branches

| Branch | State |
| --- | --- |
| `main` | Correct implementation |
| `feature/checkout-retry` | Three seeded defects, documented in `SEEDS.md` |

## MCP connector

`tools/signal/server.mjs` is the Signal MCP server, copied from the monorepo by
`npm run demo:sync` at the repository root. Add it to Alan with connector type
**Command** and command:

```text
node tools/signal/server.mjs
```

## CI

`.github/workflows/ci.yml` runs typecheck, `npm test`, and `npm run gold:test` on
Node 20 for every push and pull request. CI will fail on the seeded defects and,
sometimes, on a seeded flake — that is the scenario Signal exists to triage.
