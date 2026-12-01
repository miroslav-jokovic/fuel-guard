import type { SupabaseClient } from "@supabase/supabase-js";
import { applyingAsOf, driverPlacementIds, type DriverApplication } from "@silvicom/shared";
import { packetFieldFill } from "./packet/packetFieldValues.js";
import { addendumSections } from "./packet/packetAddendum.js";
import { renderPacketOverlay } from "./packet/packetOverlay.js";

/**
 * The filed document, as the CARRIER's own packet (D-PKT1, D-PKT5).
 *
 * ── WHAT THIS REPLACES, AND WHAT IT DOES NOT ──────────────────────────────────────────────────
 * The owner's sentence, 2026-09-14: *"when driver fills out the application link and sends it back
 * we review it as this PDF form, and resend it to the driver for signing."* Until now `file.ts`
 * rendered `render.ts`'s §391.21-shaped summary — regulation-correct, and not the document he was
 * asking for. This assembles the carrier's own 31 pages with the applicant's answers and the
 * driver's twenty-two marks drawn on top.
 *
 * ⚠ **`render.ts` is NOT deleted and must not be** (D-PKT5). Two reasons, and the second is the one
 * that decides the switch below:
 *
 *   1. §390.32(d) asks that a filed electronic record stay reproducible, and every
 *      `qualification_records` row filed before today cites a document `render.ts` produced.
 *   2. ⚠ **An application with no packet marks cannot be drawn as the packet.** The overlay draws
 *      marks; given none it produces the carrier's 31 pages with every signature line blank, which
 *      is a WORSE document than the summary — it looks like a form nobody signed. Applications filed
 *      before the ceremony shipped have zero marks and `driver_applications` is append-only, so they
 *      can never gain any.
 *
 * So: **marks decide.** A submission the server accepted since D-PKT15 has all twenty-two of them,
 * because `submitApplication` refuses one that is not signed through. An older one has none and keeps
 * rendering the way it always did.
 *
 * ⚠ **That switch belongs to `file.ts`, NOT to this function, and A2 is why the distinction now
 * matters.** `renderFiledDocument` asks "does this filed application have marks"; this function draws
 * whatever it is given. Since A2 the office's PREVIEW calls it with `marks: []` on purpose — a
 * preview happens before signing, so it always has zero marks, and a preview that applied the filed
 * document's marks-based switch would render the §391.21 summary for ever, which is the exact defect
 * A2 exists to remove (§1a C4). Blank signature lines under a DRAFT band are what the carrier's paper
 * looks like before anybody signs it.
 */

export interface PacketMarkRow {
  placement_id: string;
  signed_name: string;
  signed_at: string;
}

/**
 * Every mark on this link, for the renderer.
 *
 * ⚠ Org-filtered, like every read in this module: the API uses the service role, which BYPASSES RLS
 * (`apps/api/CLAUDE.md`'s first rule), so the scope has to be in the query.
 */
export async function packetMarksFor(
  admin: SupabaseClient,
  orgId: string,
  invitationId: string,
): Promise<PacketMarkRow[]> {
  const { data } = await admin
    .from("application_packet_marks")
    .select("placement_id, signed_name, signed_at")
    .eq("org_id", orgId)
    .eq("invitation_id", invitationId);
  return (data ?? []) as PacketMarkRow[];
}

export interface PacketDocumentInput {
  marks: readonly PacketMarkRow[];
  application: DriverApplication;
  certifiedAt: string;
  signedName: string;
  /** The driver's adopted SIGNATURE picture, when they made one (D-PKT13). The typed name is the record. */
  drawnMark?: Buffer | null;
  /**
   * The driver's adopted INITIALS picture, when they made one (Q-HUI14).
   *
   * ⚠ **Passed beside its sibling rather than folded into it**, because the renderer picks per
   * placement kind and a single "the mark" would have to be re-decided somewhere, which is how a
   * signature reached an initials line in the first place (A3). Both are optional and both fall back
   * to the typed text on their own lines only.
   */
  initialsMark?: Buffer | null;
  /**
   * The words across every sheet, for the office's PREVIEW of an unsigned packet (A2).
   *
   * ⚠ `file.ts` does not pass it and must not: a filed §391.51(b)(1) record that said DRAFT across
   * every page would be an auditor's first question. Absent here means absent in the overlay, so the
   * filing path draws exactly what it drew before this option existed.
   */
  band?: string | null;
  /** The SSN as this rendering prints it (`PacketFieldInput.ssn`, Q-AM20): masked, whole, or null. */
  ssn?: string | null;
}

/**
 * Draw the packet.
 *
 * ⚠ **The overflow is passed through, never dropped** (Q-PKT10). §391.21(b)(7) and (b)(8) ask for
 * every accident and every non-parking conviction in the preceding three years, and the carrier's
 * grids hold three of each — so a filed form that drew three and dropped the fourth would be signed,
 * filed and materially false. `renderPacketOverlay` appends the continuation sheet the carrier's own
 * page 11 asks for, and puts a notice under each grid that continues.
 */
export async function renderPacketDocument(input: PacketDocumentInput): Promise<Buffer> {
  // ⚠ Only marks at THIS applicant's stops are drawn or dated. A mark on a withdrawn line (L-1) is
  // still a row, and so is a p31b made before somebody's answer became company driver (Q-HM14) —
  // drawn, it would be a signature "as the owner-operator" under an owner-operator block the same
  // render leaves blank. Filtered HERE, once, from the payload being drawn, so the date beside a
  // line (`markedAt`) and the mark on it cannot disagree.
  const walk = new Set(driverPlacementIds(applyingAsOf(input.application)));
  const marks = input.marks.filter((m) => walk.has(m.placement_id));
  const markedAt = Object.fromEntries(marks.map((m) => [m.placement_id, m.signed_at]));
  const { placed, overflow } = packetFieldFill({
    application: input.application,
    certifiedAt: input.certifiedAt,
    markedAt,
    signedName: input.signedName,
    ssn: input.ssn ?? null,
  });
  const a = input.application;
  return renderPacketOverlay({
    marks: marks.map((m) => ({ placementId: m.placement_id, signedName: m.signed_name })),
    applyingAs: applyingAsOf(a),
    fields: placed,
    overflow,
    // ⚠ The name off the PAYLOAD, not the adopted signature. The sheet's job is to be re-attachable
    // to the right packet, and `signed_name` is how somebody signs rather than what they are called.
    applicantName: [a.first_name, a.middle_name, a.last_name].filter(Boolean).join(" "),
    drawnMark: input.drawnMark ?? null,
    initialsMark: input.initialsMark ?? null,
    band: input.band ?? null,
    // §15.3 D-CQ2: the stamp the payload carries — the filed one's own, or the invitation's laid over the
    // draft by `preview.ts` — and the answers, under the one key a draft and a filing share.
    carrierQuestions: { stamp: a.carrier_questions, answers: a.carrier_answers },
    // F2: what the carrier's paper has no place for, from the same payload the pages are filled from.
    addendum: addendumSections(a),
  });
}
