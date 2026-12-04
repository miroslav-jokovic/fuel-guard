import { z } from "zod";
import type { RetakeReason, StopReadVerdict } from "./stopReadVerdict.js";

/**
 * What the driver's stop screen says about a document it sent (LOAD-WIZARD-PLAN W7c, D-LW3): read, a page to add by
 * number, or with the office. The server judges with W4's `stopReadVerdict` — the same verdict the placard proposal
 * uses — so the driver and the office never hear two answers about one paper.
 *
 * The driver is told only what they can act on. `needs_person` reasons (readers split, a table mismatch, the tie-out)
 * are the office's, so the driver hears "the office is checking it", never a reason they cannot fix from the cab.
 */
export const STOP_READ_STATES = ["reading", "accepted", "retake", "office_checking"] as const;
export type StopReadState = (typeof STOP_READ_STATES)[number];

export const stopReadCheckSchema = z.object({
  slot: z.string(),
  state: z.enum(STOP_READ_STATES),
  /** `retake` only: the page numbers to photograph again, 1-based (empty for a POD with no signature). */
  pages: z.array(z.number().int().positive()).optional(),
  /** `retake` only: why — a POD with no receiver's signature asks for a signed copy, not a page. */
  reason: z.enum(["pages_missing", "fewer_pages_than_declared", "no_receiver_signature"] satisfies [RetakeReason, ...RetakeReason[]]).optional(),
});
export type StopReadCheck = z.infer<typeof stopReadCheckSchema>;

export const stopReadChecksResponseSchema = z.object({ checks: z.array(stopReadCheckSchema) });
export type StopReadChecksResponse = z.infer<typeof stopReadChecksResponseSchema>;

/** The read's status and, once done, its verdict → what the driver is told. A failed read is the office's. */
export function stopReadState(readStatus: string | null, verdict: StopReadVerdict | null): Omit<StopReadCheck, "slot"> {
  if (readStatus === "failed") return { state: "office_checking" };
  if (readStatus !== "done" || !verdict) return { state: "reading" };
  if (verdict.kind === "accepted") return { state: "accepted" };
  if (verdict.kind === "retake") return { state: "retake", pages: [...verdict.pages], reason: verdict.reason };
  return { state: "office_checking" };
}
