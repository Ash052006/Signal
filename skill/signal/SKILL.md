---
name: signal
description: Deterministic CI triage with the Signal MCP tools. Use when a CI run or test suite fails, when separating real defects from flakes or order dependence, when checking a diff for test tampering, or before claiming a change passes.
version: 0.1.0
---

# Signal

Use Signal instead of guessing about a red build. Signal runs the suite, classifies failures from rerun evidence, scans the diff, and produces a verdict. It does not use an LLM to decide pass or fail.

## Inputs

- `repo`: owner/name from the task or `{{trigger.repo}}`.
- `prNumber` and `headBranch` when the work is a pull request.
- Failing test names exactly as Vitest reports them.
- `baseRef`: usually `origin/main` or the PR base branch.

## Protocol

1. **Reproduce first.** Run `signal_triage_failures` with the repository's test command, the failing tests, `reruns: 5`, and `cwd` set to the checkout. If the failing names are unknown, run the suite once and list them; do not classify from a CI summary.
2. **Check history.** Run `signal_history` for prior flake rates. A high rate is context, not permission to ignore a failure.
3. **Never edit tests to pass.** Do not skip, delete, focus, rename away, weaken matchers, broaden tolerances, raise timeouts, add retries, or update snapshots to silence a failure.
4. **Repair only `REAL` failures.** Change product code, then rerun `signal_triage_failures` until no `REAL` failures remain. Leave `FLAKY`, `ORDER_DEPENDENT`, and `UNREPRODUCIBLE` results alone.
5. **Quarantine the rest with evidence.** Call `signal_quarantine` with the triage results. Confirm every entry carries a class and error signatures. Quarantine is evidence, not a way to hide a defect.
6. **Run the tamper check before finishing.** Call `signal_check_tampering` with the PR base ref and the head branch. Any `HIGH` finding blocks the change; revert the test edit. Review `MEDIUM` findings before proceeding.
7. **Submit the verdict as a test report.** Call `signal_report` with the final triage, tampering, and quarantine results. Save the returned Markdown with `create_test_report` on the task. Include the report's `result`, `summary`, and every `upperBound95`.
8. **Never claim fixed unless Signal shows it passing.** A green local command, a retry, or a flake that disappeared is not proof. The claim requires a Signal report whose result is `pass`.

## Reading the result

| Class | Meaning | Action |
| --- | --- | --- |
| `REAL` | Reproduces in reruns | Repair product code |
| `FLAKY` | Passes and fails across reruns | Quarantine with evidence |
| `ORDER_DEPENDENT` | Passes alone, fails in the suite | Fix shared state when feasible, or quarantine with evidence as `ORDER_DEPENDENT` (never label as `FLAKY`) |
| `UNREPRODUCIBLE` | Never fails again | Quarantine with the rule-of-three bound |

`upperBound95` is `3 / reruns` for zero-failure tests. It bounds the unobserved failure rate; it is not proof of correctness.

## Stop conditions

- Triage returns an error object: report the error stage and stop; do not guess a class.
- Any `HIGH` tampering finding: stop, revert the test change, and report it.
- Tests were edited: run the repository's gold tests when present, and disclose the edit.