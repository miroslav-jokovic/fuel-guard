import type { PaperAuditView } from "./documentReadingContract.js";
import { arithmeticBacks, readersAgree, type FieldEvidence } from "./fieldEvidenceContract.js";
import { shippingFieldCriticality } from "./shippingDocumentContract.js";

/**
 * The read checks (LOAD-WIZARD-PLAN W4: D-LW2 layers 2–6, D-LW3 checks 2–5). One stop document's read
 * becomes ONE verdict the stop's Complete lock (D-LW4) and the placard proposal (W6) can act on:
 *
 *   accepted      every layer that applies passed;
 *   retake        the paper itself says a page is missing — ask for it BY NUMBER before the driver leaves
 *                 the dock (D-LW3.2), or the read is of the wrong thing (no receiver signature on a POD);
 *   needs_person  anything else. Fail closed (D-LW2): a layer that cannot tell is a person's question,
 *                 never a guess and never a pass.
 *
 * Nothing here re-implements a check. Every layer is a fact the reader already produces and an office
 * screen already shows, and this only reads it (CLAUDE.md "deriving beats restating"):
 *
 *   D-LW2.2 two reads agree        `readersAgree` on every ENGINE-critical field (`shippingFieldCriticality`
 *                                  — the placard engine's inputs, a superset of the plan's five: id, class,
 *                                  PG, quantity, weight). `null` (one reader only) fails like `false`.
 *   D-LW2.3 the 172.101 table      the audit's `paper_psn_matches_hmt` and `paper_class_pg_match`.
 *   D-LW2.4 McLeod tie-out         `tieOut`, the caller's comparison against the order. On a hazmat paper
 *                                  "unknown" fails closed; elsewhere only "disagrees" stops (D-LW3.5).
 *   D-LW2.5 arithmetic             `arithmeticBacks === false` on any field: the rows do not sum to the
 *                                  printed total. `null` (no total printed) is not a failure.
 *   D-LW2.6 required content       `paper_er_phone` (172.604) and `paper_certification` (172.204).
 *   D-LW3.1 the driver's count     fewer images than the driver said the shipper gave them.
 *   D-LW3.2 "Page n of N"          `paper_page_complete`'s `pages_missing` → retake those pages. A
 *                                  duplicate page (D-LW3.4) shows up here too: two "1 of 2" and no "2 of 2"
 *                                  is page 2 missing (reader P6 dedupe was withdrawn, D-DR23).
 *   D-LW3.3 certification present  as D-LW2.6 on a hazmat paper; on a POD, the receiver's signature.
 *
 * Numbering failures other than a missing page (unnumbered images, no total on page 1) are a person's
 * question on a hazmat paper (172.201(c) is the shipper's duty, not something a retake fixes) and do not
 * apply to a non-hazmat BOL, which often prints no numbers at all (D-LW3, last line).
 *
 * D-LW2.7 (a person approves the placards) is W6's, after an `accepted` read; this verdict never stands in
 * for that approval.
 */
export type StopReadVerdict =
  | { kind: "accepted" }
  | { kind: "retake"; pages: number[]; reason: RetakeReason }
  | { kind: "needs_person"; reasons: NeedsPersonReason[] };

export type RetakeReason = "pages_missing" | "fewer_pages_than_declared" | "no_receiver_signature";

export type NeedsPersonReason =
  | "not_read"
  | "readers_disagree"
  | "one_reader_only"
  | "hazmat_table"
  | "totals_do_not_add_up"
  | "emergency_phone"
  | "shipper_certification"
  | "page_numbering"
  | "tie_out_disagrees"
  | "tie_out_unknown"
  | "receiver_signature_unclear";

/**
 * `no_order` (W5, D-LW17): the paper belongs to NO McLeod order — a driver's own hazmat check, made outside any
 * dispatched load. There is nothing to tie out against, which is different from an order the comparison could not
 * read (`unknown`, fails closed on hazmat paper). Every other layer still applies, and a person still approves the
 * placards (D-LW2.7) with the pages beside the record.
 */
export type TieOut = "agrees" | "disagrees" | "unknown" | "no_order";

export interface StopReadInput {
  /** `bol` at a pickup, `pod` at a delivery (D-LW6). */
  slot: "bol" | "pod";
  /** The read's field evidence; empty when there is no read yet or it was refused. */
  evidence: readonly FieldEvidence[];
  /** The printed-paper audit (`auditForRead`); null when the read did not parse. */
  audit: PaperAuditView | null;
  /** Pages the driver said the shipper gave them (D-LW3.1); null when not asked. */
  declaredPages: number | null;
  /** Images actually in the assembly. */
  imageCount: number;
  /** McLeod's order against the read (D-LW2.4, D-LW3.5). */
  tieOut: TieOut;
}

const TABLE_RULES = ["paper_psn_matches_hmt", "paper_class_pg_match"] as const;
const CONTENT_RULES: Readonly<Record<string, NeedsPersonReason>> = {
  paper_er_phone: "emergency_phone",
  paper_certification: "shipper_certification",
};
const LINE_PATH = /^hazmat\.lines\[\d+\]\./;
const SIGNATURE_PATH = "execution.receiverSignaturePresent";

export function stopReadVerdict(input: StopReadInput): StopReadVerdict {
  const { evidence, audit } = input;
  if (evidence.length === 0 || !audit) return { kind: "needs_person", reasons: ["not_read"] };

  // D-LW3.1 first: a page the driver never photographed is the cheapest fix, at the dock.
  if (input.declaredPages != null && input.imageCount < input.declaredPages) {
    const pages: number[] = [];
    for (let n = input.imageCount + 1; n <= input.declaredPages; n++) pages.push(n);
    return { kind: "retake", pages, reason: "fewer_pages_than_declared" };
  }

  const hazmat = evidence.some((e) => LINE_PATH.test(e.path));
  const results = audit.results;
  const pageRule = results.find((r) => r.ruleId === "paper_page_complete");
  if (pageRule?.outcome === "fail" && pageRule.reason === "pages_missing") {
    const missing = pageRule.facts.missingPages;
    const pages = Array.isArray(missing) ? missing.filter((n): n is number => typeof n === "number") : [];
    return { kind: "retake", pages, reason: "pages_missing" };
  }

  const reasons = new Set<NeedsPersonReason>();

  if (input.slot === "pod") {
    const signature = evidence.find((e) => e.path === SIGNATURE_PATH);
    const agree = signature ? readersAgree(signature) : null;
    if (agree === true && signature?.value === false) {
      return { kind: "retake", pages: [], reason: "no_receiver_signature" };
    }
    if (agree !== true || signature?.value !== true) reasons.add("receiver_signature_unclear");
  }

  if (hazmat) {
    for (const e of evidence) {
      if (shippingFieldCriticality(e.path) !== "engine") continue;
      const agree = readersAgree(e);
      if (agree === false) reasons.add("readers_disagree");
      else if (agree === null) reasons.add("one_reader_only");
    }
    for (const r of results) {
      if (r.outcome === "pass") continue;
      if ((TABLE_RULES as readonly string[]).includes(r.ruleId)) reasons.add("hazmat_table");
      const content = CONTENT_RULES[r.ruleId];
      if (content) reasons.add(content);
    }
    if (pageRule && pageRule.outcome !== "pass") reasons.add("page_numbering");
    if (input.tieOut === "unknown") reasons.add("tie_out_unknown");
  }

  if (evidence.some((e) => arithmeticBacks(e) === false)) reasons.add("totals_do_not_add_up");
  if (input.tieOut === "disagrees") reasons.add("tie_out_disagrees");

  return reasons.size === 0 ? { kind: "accepted" } : { kind: "needs_person", reasons: [...reasons] };
}
