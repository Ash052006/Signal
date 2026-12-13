Handle failed CI for {{trigger.repo}} PR #{{trigger.prNumber}} on {{trigger.headBranch}}.

1. Check out {{trigger.headBranch}} at the failing commit and run the suite once to list the failing test names.
2. Reproduce first with signal_triage_failures: use the repo's test command, those failing tests, reruns 5, and cwd ".".
3. Read signal_history for prior flake rates; treat it as context, not permission.
4. Never edit tests to pass. Do not skip, delete, weaken, retime, retry, or snapshot away a failure.
5. Repair only REAL failures in product code, then rerun signal_triage_failures until no REAL remains.
6. Quarantine `FLAKY` and `UNREPRODUCIBLE` results (and `ORDER_DEPENDENT` if shared state is not fixed in this PR) with `signal_quarantine`, keeping their evidence.
7. Run signal_check_tampering with baseRef origin/main, headRef {{trigger.headBranch}}, cwd ".".
8. Stop on any HIGH tampering finding; revert the test edit and report file, line, rule, and evidence.
9. Build the verdict with signal_report using the triage, tampering, and quarantine results.
10. Submit the returned Markdown as a test report on the linked task; include result, summary, and upperBound95.
11. Never claim fixed unless Signal shows it passing.

Do not merge. Do not push test changes. Report tool errors verbatim and stop.