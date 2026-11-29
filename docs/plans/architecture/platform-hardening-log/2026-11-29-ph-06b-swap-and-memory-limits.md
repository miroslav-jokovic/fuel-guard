# 2026-11-29 — PH-06b: swap and a memory ceiling per container

**Why.** PH-10's first attempt (#2740) added one Node container to staging's 3.8 GB t4g.medium. With no
swap and no per-container limit the kernel OOM-killed Node twice (04:03 and 04:12 UTC) and every
request hung for ~1.5 h until the revert (#2743). The retry order recorded then: PH-12 compiled build
(#2765), per-container `mem_limit`, a swap file, then PH-10 again on staging alone.

**What changed.**
- `host.sh` step 5: `/swapfile`, 2 GB, written with dd (no holes), in `/etc/fstab`, `vm.swappiness = 10`.
  Applied by `deploy.sh` → staging on merge, production at the next release.
- `compose.yml`: `mem_limit` on api, worker, web, console and caddy from `API_MEM`, `WORKER_MEM`,
  `WEB_MEM`, `CONSOLE_MEM`, `CADDY_MEM` in each `<env>.env` (2g / 2g / 768m / 512m / 256m on both servers).
  Docker's default memory+swap ceiling is twice the limit, so a container may swap rather than die.
- CloudWatch agent also sends `swap_used_percent`.

**How the sizes were chosen.** An idle compiled Node container is ~350 MiB (PH-12 measurement);
api and worker carry the OCR engine on top (~0.5 GB loaded, ~1.2 GB after a page, pageOcr.ts). The
ceilings sum to 3.5 GB on staging (api 1, worker 0) and 7.5 GB on production (api 2, worker 1) — inside
each host's RAM, so the per-container limit, not the host-wide OOM killer, is what acts first.
Not yet measured per container on the servers (the AWS session expired before `docker stats` could be
read); the first staging day after merge is the check: no container near its limit in `docker stats`,
no `OOMKilled: true` in `docker inspect`.

**Undo.** Revert the PR; `swapoff /swapfile` and drop its fstab line if swap itself is the problem.
