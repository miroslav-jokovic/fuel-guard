# PH-10 + PH-11 reverted — staging stopped answering after the deploy (2026-11-29)

Progress entry for `PLATFORM-HARDENING-PROGRAM-PLAN.md` (D-PH6). Undoes #2740 (f7027cf64); the
`2026-11-28-ph-10-ph-11-lanes-off-api.md` entry stays as the record of what was tried.

## What happened (measured 2026-11-29 ~05:15Z)

- `image.yml` `deploy-staging` on f7027cf64 (#2740) failed after 4 min: `docker compose up --wait` never saw
  `web:8080` or `console:8090` healthy (Caddy: `connect: connection refused`).
- The next deploy, f4abdc584 (#2742, docs only), failed in 2 s with no output from the server.
- `staging-api.360.silvicominc.com` then timed out entirely, Caddy included: not a 502, no answer at all.
  Production (04bed0d, schema 0663) was unaffected and answered normally.

## Likely cause (NOT confirmed — the AWS session had expired, so the SSM output was not read)

Staging is a `t4g.medium` (4 GB). Before #2740 it ran api + web + console, with the worker at zero
(`RUN_SCHEDULERS=false`). #2740 added `worker-egress` — one more full app process (node + tsx, the same image
as api) — because staging's `EGRESS_LANES=mail` is not empty. One more app-sized process on 4 GB is the most
likely reason the box stopped answering. Production is 8 GB with more containers already, so the same change
would have cost it less, but nobody had measured that headroom either.

## Why reverted rather than fixed forward

The owner asked for the release now; the release train ships main, and main carried a server layout whose
only test had taken staging down. Reverting puts the release back on the layout production already runs.
#2738's `DB_BACKUP` lines, which landed beside the lane lines, are kept.

## To land PH-10 again

1. Read SSM commands `0daeb56a-0d96-487e-be8e-aeafafc05139` and `56af8d3a-ad7d-4ce4-9e5b-e5c32008ae89` on
   `i-0f86e0b17f4794168` and the box's `dmesg` for OOM kills — confirm or refute the memory cause.
2. Measure free memory on both servers with the current layout before adding a container.
3. Candidate answers: (a) staging runs no `worker-egress` (move `mail` to the `general` worker there);
   (b) memory limits per container in `compose.yml`; (c) staging to `t4g.large`. Recommendation: (a) for
   staging plus (b) everywhere, so one process can never starve the proxy again.
4. Re-merge only with a green `deploy-staging` on the PR's tree checked before the release.
