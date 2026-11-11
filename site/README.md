# Signal site

A single static page with no backend, no build step, and no external assets.

```bash
npm run site
# http://localhost:4173
```

Set `PORT` to change the port. `serve.mjs` only serves files from this directory.

## Data

| File | Source |
| --- | --- |
| `data/tier1.json` | Copy of `bench/results/tier1.json` |
| `data/demo-trace.json` | Recorded replay trace |
| `data/tier2.json` | Two harness self-tests, clearly marked as samples |

The Tier 2 table is intentionally labelled as a small sample. Replace those runs
with real judge output from the 12-run experiment before drawing conclusions.