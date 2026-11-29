# 2026-11-29 — PH-12: the servers run compiled JavaScript

**What changed.** `scripts/build-server.mjs` compiles `@silvicom/api`, `@silvicom/admin-api` and every
workspace package they reach (derived from `workspace:` dependencies) into a sibling `dist-server/`. The
image build runs it; `CMD`, compose's worker command and the console start
`node --conditions=silvicom-server --enable-source-maps …/dist-server/*.js`. Each library's export names a
`silvicom-server` file ahead of `default`, so vite, vitest, tsc and Metro keep reading `src/`. `tsx` is
still installed in the image (dev dependencies are), but no server process loads it.

**Why file by file for the apps.** ~25 modules read a file beside themselves through `import.meta.url`
(agent prompts, PDF fonts, packet templates, the OCR worker, migrations for `/api/version`, `web/dist`).
One bundle would move every one of those paths. The app trees compile in place with the same depth and
every non-TS file copied; libraries are one bundled file each, because `capture-engine` imports siblings
without an extension (Metro's style) and only a bundler resolves that.

**The check.** After compiling, every compiled module is imported in a child node with the servers'
flags and an empty environment (`pnpm lint:server-build`, CI `typecheck` job, and the image build). On
the first run it caught 116 modules failing on capture-engine's extensionless imports — the class of
fault that would otherwise have failed a container at start.

**Measured** (local arm64 image, same image both ways, api with schedulers off and OCR warm off, RSS 20 s
after `/healthz` answered; six runs each):

| | `node --import tsx` | compiled |
|---|---|---|
| Memory per api container | 582–724 MiB (median ~593) | **346–351 MiB** |
| `/tmp` after start | 36 MB | 5.7 MB |
| Seconds to first `/healthz` 200 | 3.5–11.4 (median ~8) | 1.8–14.5 (median ~4.2) |

So about **−245 MiB per Node container**: on staging's 3.8 GB host (api, worker, web, console) roughly
0.9 GB back — more than the one extra container that took staging down in PH-10's first attempt.
Boot time is noisy on a laptop; the staging measurement after merge is the number of record.

**Still to do after merge.** Read staging's `mem_used_percent` across the deploy and in steady state, and
record it here; then PH-06b (per-container `mem_limit` + 2 GB swap) before PH-10 is retried.
