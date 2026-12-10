# DSW-R0 — the document reader's real peak, and a child process's cost (measurement only)

Dispatch workers, Build 1, 2026-12-09. No migration. Plan: `../DISPATCH-WORKERS-PLAN.md` §9 DSW-R0, D-DSW60,
D-DSW73, D-DSW93, E32, E35. The lane itself is NOT built yet: its memory limit waits on Q-DSW37.

## Method

`apps/api/src/scripts/measureDispatchReader.ts`, run with the compiled server
(`node --conditions=silvicom-server apps/api/dist-server/scripts/measureDispatchReader.js <case>`) inside the
server image's `source` stage (`infra/image/Dockerfile`, Node 26.15.0, arm64 — the t4g architecture), one fresh
container per case, pinned to two cores (`--cpuset-cpus 0-1`, a t4g.large's count). OCR models are held in a
Docker volume, downloaded once. The peak is the container's own cgroup `memory.peak`. That is what a
`mem_limit` caps, and it counts the OCR worker thread and any child.

What a read does, as `executeRead` does it: draw every page (`normaliseSource`, pdf.js at 300 DPI), size each page
for the model at the high tier (`sentCopyOf`), base64 the bodies, and run the OCR engine over every page. The
model calls are not made (they leave as an HTTPS body).

- `typical`: a planted three-page born-digital rate confirmation (made-up text, no real document).
- `worst`: the most the intake allows, ten full-page 300-DPI noise scans, 22.9 MB.
- `child`: `worst`'s drawing done in a forked child process.
- `DSW_MEASURE_OCR=off` reads the same document without the OCR engine.

## Measured (Node 26, two cores)

| Case | Peak (cgroup) | Stages |
|---|---|---|
| typical, OCR on | 3,601 MB | draw 2.6 s, size 0.5 s, OCR 64.6 s |
| typical, OCR off | 549 MB | draw 2.4 s, size 0.4 s |
| worst, OCR on | 4,059 MB | draw 27.3 s, size 8.0 s, OCR 41.2 s |
| worst, OCR off | 1,396 MB | draw 26.3 s, size 7.8 s |
| child (worst's drawing) | 1,325 MB container; child 940 MB, parent 1,044 MB | spawn 5 ms; drawing 25.8 s in the child vs 26.3 s in-process |

- Under a hard cap, `typical` with OCR was **killed (OOM, exit 137) at 2 GB and at 3 GB**, and finished at 4 GB
  (peak 3,367 MB).
- Earlier runs on Node 22 (unpinned, then pinned) gave the same picture: 3.3 – 3.8 GB with OCR.
- **A child process costs almost nothing in time** (5 – 113 ms to start). Its memory is its own ~0.9 – 1.0 GB
  while it draws, and it is released when it exits.

*Caveats:* a Mac's Docker VM, not a t4g. Memory is a property of the code and should transfer; seconds will not.
Noise pages are the worst case for drawing and sizing, not for OCR (the typical page's OCR took longer). E32's
"about 1.2 GB" was the OCR engine alone, measured on a laptop (TWO-CLICK-READER-PLAN Q-TC7).

## What the plan could not answer → Q-DSW37 (and U66), added to the plan

Production has about 2 GB free at its worst hour (E35). A read with OCR does not fit. Written into §10 as
**Q-DSW37** with three candidates. Recommendation (b): a born-digital rate confirmation is read without OCR (its
witness is its own text layer, CHK-9), with the lane at 1.75 GB; a scan is recorded and not read in Build 1, and
the scanned share (new **U66**) decides whether production grows. Staging (8 GB) can run with OCR meanwhile.
**Waiting on the owner.**
