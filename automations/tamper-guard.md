Guard tests in {{trigger.repo}} PR #{{trigger.prNumber}} on {{trigger.headBranch}}.

1. Compare the PR base with {{trigger.headBranch}}; do not edit test files.
2. Run signal_check_tampering with baseRef origin/main, headRef {{trigger.headBranch}}, cwd ".".
3. Treat any HIGH finding as a failed check: comment file, line, rule, and evidence; do not merge.
4. Review MEDIUM findings with signal_report; a mixed verdict needs a human decision before merge.
5. If only LOW findings or none, report pass with the finding list.
6. Run signal_triage_failures when results are ambiguous; repair only REAL failures in product code.
7. Never edit tests to pass and never relax an assertion to silence a finding.
8. Never claim fixed unless Signal shows it passing.
9. Submit signal_report as a test report; include result, summary, and upperBound95.
10. Leave the final verdict as a PR comment with the report link.