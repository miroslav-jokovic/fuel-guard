# PH-10 revert — the cause is confirmed: the kernel ran out of memory (2026-11-29)

Follow-up to `2026-11-29-ph-10-reverted.md`, read once the owner's AWS session was back.

| Evidence (staging, i-0f86e0b17f4794168) | Read |
|---|---|
| Kernel log | `Out of memory: Killed process … (node) anon-rss:1283628kB` at **04:03 UTC**, again (`anon-rss:1228028kB`) at **04:12**, both `global_oom` (the whole host, not one container's limit) |
| Swap | **none** (`swapon --show` empty) |
| `mem_used_percent` (CloudWatch agent, max per 5 min) | 56 % before the deploy; **85 %** in the samples the agent could still send during it |
| Load average, 15 min | 14.9 on a 2-vCPU host: paging and restarts |

So adding `worker-egress` (one more Node process, each 1.2–1.3 GB resident once it has compiled the API
through `tsx`) to a 3.8 GB host left no room for the deploy's overlap of old and new containers. The kernel
killed Node processes, and `restart: unless-stopped` brought them back into the same shortage.

## What this changes in the retry order

1. **PH-12 (compiled JavaScript)** is confirmed as first: it removes the per-process compile cost.
2. **`mem_limit` per app container** (compose), so one process's peak is that container's OOM, not the host's.
3. **A 2 GB swap file on both hosts** (`host.sh`, ~$0: same EBS volume): a peak then slows a deploy instead of
   killing processes. New item, PH-06b.
4. Then PH-10 on staging alone, watching `mem_used_percent` through the deploy before it goes to production.

Production (t4g.large, 7.6 GB) runs api ×2 + worker + web + console today. Its peak during a release
deploy has not been measured: the agent reaches it with the next release (#2739), so the first
release's `mem_used_percent` goes here.
