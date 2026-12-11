import { unknownAnswer, type UnitAnswer } from "@silvicom/shared";

/**
 * The largest document the dispatch lane reads (DISPATCH-WORKERS-PLAN D-DSW122). One constant, read by the
 * lane's document read (DSW-B0/B1) and by DSW-R0's measurement, so the measured peak and the enforced cap
 * cannot drift apart.
 *
 * A rate confirmation is one to three pages, and many carry two or three more of terms, so the cap is six (MAIN,
 * 2026-12-11: four would send ordinary ones to a person). Whether it moves is U72. The intake as a whole accepts 25 MB and ten pages (D-DSW60, E44);
 * a read of that largest file peaked at 1.40 – 1.46 GB without OCR (2026-12-09), which leaves production about
 * 0.2 GB once the lane's idle 350 MiB is counted (E35), and the host could then kill the api. So the lane reads
 * less than the intake accepts, and its memory limit is sized from the peak measured AT this cap plus 25 %
 * (orchestrator-log/2026-12-11-DSW-R0-dispatch-lane.md).
 *
 * Above the cap the document is not read: it stays with the dispatcher, as every rate confirmation does today.
 */
export const DISPATCH_READ_LIMITS = { maxPages: 6, maxBytes: 5 * 1024 * 1024 } as const;

/**
 * May the lane read this document? Pure: takes the file's size and its page count, which the intake counts
 * before anything is drawn (D-DSW60). Over a limit, an unknown that names the limit (D-DSW18, D-DSW98).
 */
export function dispatchReadBound(file: { bytes: number; pages: number }): UnitAnswer<{ bytes: number; pages: number }> {
  const { maxPages, maxBytes } = DISPATCH_READ_LIMITS;
  if (file.pages > maxPages) {
    return unknownAnswer(`the document has ${file.pages} pages; the dispatch lane reads at most ${maxPages}, so it stays with the dispatcher`);
  }
  if (file.bytes > maxBytes) {
    const mb = (n: number) => (n / (1024 * 1024)).toFixed(1);
    return unknownAnswer(`the document is ${mb(file.bytes)} MB; the dispatch lane reads at most ${mb(maxBytes)} MB, so it stays with the dispatcher`);
  }
  return { bytes: file.bytes, pages: file.pages };
}
