import { body, heading, muted, newDrawing, title } from "../../../lib/pdfDraw.js";
import { FCRA_SUMMARY } from "../fcraSummary.js";

/**
 * "A Summary of Your Rights Under the Fair Credit Reporting Act", printed to hand to an applicant at the desk
 * (ADD-AND-SEND-PLAN.md Q-AS3, ruled (b) then (a), 2026-11-30).
 *
 * FCRA §604(b)(2)(B) requires the summary before any consumer report is pulled. On the link it is Part 1's last
 * screen; at the desk it is this paper, and "Finish Part 1 at the desk" records that it was handed over
 * (`fcra_summary_paper_at`, 0671). The words are `FCRA_SUMMARY` — the same text, checked against the Bureau's
 * form, that the link serves — drawn on request, never stored, so a revision reaches both at once.
 *
 * ⚠ Nothing of the carrier's or the applicant's is printed on it: it is the Bureau's notice, not a form to sign.
 */
export async function fcraSummaryPdf(): Promise<Buffer> {
  const s = FCRA_SUMMARY;
  const { doc, done } = newDrawing(s.title);
  muted(doc, s.spanishNote);
  doc.moveDown(0.6);
  title(doc, s.title);
  doc.moveDown(0.4);
  for (const p of s.intro) {
    body(doc, p);
    doc.moveDown(0.4);
  }
  for (const right of s.rights) {
    heading(doc, right.heading);
    for (const block of right.blocks) {
      if (typeof block === "string") body(doc, block);
      else for (const item of block) body(doc, `•  ${item}`);
      doc.moveDown(0.3);
    }
  }
  doc.moveDown(0.4);
  body(doc, s.closing);
  heading(doc, `${s.contactsHeading.business} — ${s.contactsHeading.contact}`);
  for (const c of s.contacts) {
    body(doc, c.business);
    muted(doc, c.contact.join(", "));
    doc.moveDown(0.3);
  }
  doc.moveDown(0.6);
  muted(doc, `Form version ${s.version}. Source: ${s.sourceUrl}`);
  doc.end();
  return done;
}
