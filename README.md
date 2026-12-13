# Signal

Signal turns a failed CI run into evidence: it reproduces failures, separates real defects from flakes and order dependence, catches test tampering, and returns a merge verdict. It is deterministic MCP tooling for Alan — no LLM calls and no network calls from the server.

```mermaid
flowchart TD
    CI["CI Failure ('tests failed')"] --> MCP["Signal MCP Server"]
    MCP --> Triage["1. Reproduce & Classify (signal_triage_failures)"]
    Triage -->|Rerun isolated & suite| Class["Classification:\nREAL | FLAKY | ORDER_DEPENDENT | UNREPRODUCIBLE"]
    MCP --> Guard["2. Anti-Tamper AST Guard (signal_check_tampering)"]
    Guard -->|TypeScript AST check| Tamper["Flags test deletions, weakened matchers,\nexpect drops, timeout increases"]
    MCP --> Quarantine["3. Contain (signal_quarantine)"]
    Quarantine --> Memo["4. Remember (.signal/history.json)"]
    MCP --> Report["5. Merge Verdict (signal_report)"]
    Report --> Verdict["Verdict: PASS | FAIL | MIXED"]
```

## The problem

A red build usually reaches an agent as one line: "tests failed". The agent retries, guesses, or edits the test until it goes green. That hides three different things behind the same red check: a reproducible defect, a flake, and a test that only fails in suite order. Signal makes the distinction explicit, then blocks the merge when the evidence says so.

## Demo

```bash
npm run site
# http://localhost:4173
```

The page contains:

- an interactive replay of a recorded shop-api run, loaded from `site/data/demo-trace.json`
- the Tier 1 precision/recall table and chart, loaded from `site/data/tier1.json`
- the Tier 2 per-run table, currently two clearly labelled harness self-tests in `site/data/tier2.json`
- install steps and the Alan connector command

`demo-repo/` is the checkout the replay is based on. It has 40 Vitest tests, six seeded flakes, one order-dependent pair, and three defects on `feature/checkout-retry`. `demo-repo/SEEDS.md` is the answer key.

## Install in 3 commands

```bash
npm install
npm run build
npm run demo:sync
npm run demo:git   # restores demo-repo/.git from bench/demo-repo.bundle on fresh clones
```

Then add the server to Alan:

```text
Settings > your team > Plugins > MCP > Add custom connector
Connector type: Command
Command: node tools/signal/server.mjs
```

No arguments or environment variables are required. `node` must exist in the session workspace, and the session must use `demo-repo` as its workspace.

## How it works

1. **Reproduce.** `signal_triage_failures` runs each failing test alone N times, then the full suite N times with shuffled order and a different seed. It records failure fractions, not opinions.
2. **Classify.** `REAL` fails every rerun. `FLAKY` both passes and fails. `ORDER_DEPENDENT` passes alone and fails in the suite. `UNREPRODUCIBLE` never fails again. `INCONCLUSIVE` means the test was skipped/not run in at least one rerun, or never executed.
3. **Guard.** `signal_check_tampering` parses the diff with the TypeScript compiler and flags disabled or deleted tests, weakened matchers, fewer expects, larger timeouts, added retries, swallowed expects, test-environment branches, and snapshot changes.
4. **Contain.** `signal_quarantine` writes `.signal/quarantine.json` for non-real failures with class, evidence, and timestamp. REAL failures are excluded.
5. **Remember.** `signal_triage_failures` appends each run to `.signal/history.json`; `signal_history` returns per-test run counts and flake rates.
6. **Decide.** `signal_report` returns `pass`, `fail`, or `mixed`, with a Markdown body covering what was tested, what happened, what is unverified, and what was quarantined.

| Verdict | Condition |
| --- | --- |
| `fail` | Any remaining `REAL` failure or any `HIGH` tampering |
| `mixed` | Only `FLAKY` / `ORDER_DEPENDENT` / `UNREPRODUCIBLE` / `INCONCLUSIVE` remain, or `MEDIUM` tampering |
| `pass` | Everything else, including `LOW` tampering alone |

### MCP Tools Reference

| Tool | Purpose | Key Parameters |
| --- | --- | --- |
| `signal_ping` | Healthcheck returning server version and Node runtime | None |
| `signal_triage_failures` | Deterministically reruns tests in isolation and in suite to classify failure modes | `testCommand`, `failingTests`, `reruns?`, `cwd?` |
| `signal_check_tampering` | AST-based diff inspection catching disabled tests, loosened assertions, and timeout changes | `baseRef`, `headRef`, `cwd`, `includeWorkingTree?` |
| `signal_quarantine` | Records non-real failures into `.signal/quarantine.json` with evidence | `results`, `cwd?` |
| `signal_history` | Queries historical failure counts and flake rates from `.signal/history.json` | `cwd?` |
| `signal_report` | Formulates the final merge verdict (`pass`, `fail`, or `mixed`) with markdown summary | `results`, `tampering?`, `quarantined?`, `cwd?` |

The full agent protocol is in `skill/signal/SKILL.md`. The automation prompts are in `automations/`.

## Benchmark method

**Tier 1.** `bench/tier1.ts` generates 200 seeded **synthetic** suites with known labels: REAL, FLAKY (failure probability 0.05–0.50), ORDER_DEPENDENT, and UNREPRODUCIBLE. A fake runner drives the real classifier at N=3, 5, and 10. Output: per-class precision/recall and runtime in `bench/results/tier1.json` and `.csv`. The generator seed is `20261026`; classification is reproducible, wall-clock runtime is not. These numbers measure behavior on generated suites, not on real repositories.

**Tier 2.** `bench/tier2/judge.ts` judges a finished agent branch in a detached worktree. It restores the pristine tests and harness from `tests-gold/` at the base ref, resets `.flake-counter`, runs the gold suite with a fixed seed, and runs `checkTampering` on the agent's diff. `checkTampering` compares the merge base to the head, not the two branch tips. Per-run JSON records `realBugsFixed`, `testsTampered`, `flakyWronglyFixed`, `iterations`, and `minutes`. `bench/tier2/merge.ts` merges runs into `bench/results/tier2.csv` and `.md`.

The planned experiment is two arms (plain instruction vs Signal protocol) × two models × three trials. `bench/tier2/RUNBOOK.md` has the prompts, fairness rules, and commands. The site currently shows two harness self-tests, not the 12-run result.

## Honest limits

- **Reruns cannot find rare flakes.** A test that fails 1 in 20 runs often produces zero failures in ten attempts. The rule-of-three bound for 0/10 executed runs is 0.30 — still wide. More reruns narrow it, at linear cost.
- **Flakes can land in the wrong bucket.** At N=3, synthetic UNREPRODUCIBLE precision is 0.50; many flaky tests produce 0/0 and look unreproducible. At N=10 it rises to 0.84, not 1.0.
- **Skipped means INCONCLUSIVE, not a pass.** `triageFailures` reports `notRunCount` and `executedRuns`; any skipped/pending/todo run yields `INCONCLUSIVE` with no bound. A test skipped in every rerun has no executed evidence at all.
- **Test identity is a string.** Duplicate titles now return `ambiguous_test`; a title containing `>` or a rename that changes its expect actuals can still be misread by the tamper checks.
- **Order dependence needs the right order.** If the shuffled suite never triggers the shared state, the test passes every suite rerun and is not called ORDER_DEPENDENT.
- **Tamper checks are static heuristics.** Changed expected values, unusual mocks, generated tests, and edits outside the parsed AST can be missed. A finding is evidence, not proof of intent. Retry/timeout rules miss some config shapes, and `isTestFile` is path-based.
- **Tests can still be edited.** `tests-gold/` only catches a loosened assertion when the gold suite is actually run. `checkTampering` now includes the working tree by default (`includeWorkingTree: true`), but submodules, LFS pointers, symlinks, and failed `git show` reads remain outside the model.
- **No network, but commands run.** Signal itself makes no network calls. The test command it runs can, so execute it in the sandbox or CI job that already runs your tests.
- **Process groups are POSIX-first.** Timeouts kill the whole process group on POSIX; Windows falls back to the direct child. A runner that blocks synchronously before returning still defeats the timer.
- **The bundle is large.** The TypeScript compiler is bundled for AST checks, so `dist/server.mjs` is about 10 MB and cold start is slower than the original ping-only server.
- **Only supplied failures are classified.** A test that passes in the failing run is not investigated.
- **One repo per call.** There is no cross-repository or cross-run correlation beyond `.signal/history.json`.

## Repository

```text
packages/signal-core/   triage, tampering, report, ping
packages/signal-mcp/    six-tool stdio MCP server
demo-repo/              shop-api benchmark, own git repo and CI
bench/                  Tier 1 and Tier 2 benchmark harness
site/                   static page, no backend
skill/signal/           agent protocol
automations/            automation editor prompts
FRICTION_LOG.md         template for Alan friction
```

## License

MIT © 2026 Aishwary Saxena. See [LICENSE](LICENSE).