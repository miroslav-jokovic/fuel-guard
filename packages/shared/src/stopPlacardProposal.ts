import type { HazmatProduct } from "./hazmatApi.js";
import { buildEngineLines, emptyLine, equipmentFromTrailerType, type CalcLineForm } from "./hazmatCalcForm.js";
import { isVehiclePackaging } from "./hazmatPackaging.js";
import type { ReadBolLine, ReadBolLines } from "./bolReadLines.js";
import type { NeedsPersonReason, RetakeReason, StopReadVerdict } from "./stopReadVerdict.js";

/**
 * A driver's stop BOL read → the placard proposal, or why there is none (LOAD-WIZARD-PLAN W6b, D-LW7).
 *
 * The chain is W4's verdict (`stopReadVerdict`), W6b0's McLeod tie-out (inside that verdict), W6a's reading of the
 * lines (`readBolLines`) and the calculator's own form → engine-line functions (`hazmatCalcForm.ts`). This file adds
 * only the decision between them; it re-implements none of them, so the proposal and the office Placard calculator
 * cannot place a line differently.
 *
 * It proposes ONLY when every line can go to the engine as read:
 *   - the verdict is `accepted` (a `retake` or `needs_person` read is not a fact the engine may work from, D-LW2);
 *   - every loaded line names its Hazardous Materials Table row, found by that exact `hmtRef` in the dataset — a
 *     line without one would be DROPPED by `buildEngineLines` (fail-closed for a person at a form, but silent for a
 *     job), and a proposal missing a line is an under-placarded truck;
 *   - no line rests on pass B's reading alone and none says Combustible liquid (§173.150(f) is a person's election,
 *     D1). Both are things the calculator asks a person about; the job cannot ask, so it does not propose.
 * Anything else is `not_proposed` with its reason, for the stop's Follow-ups line (W8) — never a guessed proposal.
 *
 * Even a proposal is never the approval: the record it becomes carries `source_read_id`, and every run on it is
 * held for a person (`HAZMAT_PERSON_APPROVES_FLAG`, D-LW2.7).
 */

/** One read line as calculator form fields, and what a person must decide that the form cannot hold. */
export interface ReadLineForm {
  form: CalcLineForm;
  notes: string[];
}

/**
 * One read line → the calculator's form line. The form half of the office prefill (`bolPrefill.ts`'s
 * `prefillLine`, whose screen words stay in the web), moved here so the proposal fills a line exactly as the
 * calculator does.
 */
export function readLineForm(l: ReadBolLine, product: HazmatProduct | null, equipmentType: string): ReadLineForm {
  const form = emptyLine(equipmentType);
  const notes: string[] = [];
  if (l.onlyPassB) notes.push("Only one of the two readers saw this line. Check it against the page.");
  form.product = product;
  if (l.saysCombustible) {
    notes.push("The paper says Combustible liquid. Tick the §173.150(f) reclassification only if the shipper made that election.");
  }
  // Package type: the shared reading of the printed phrase; an unknown phrase leaves the equipment's default.
  if (l.packageType) form.packageType = l.packageType;
  // A tank is the packaging itself: the form hides the count there and the engine never takes one
  // (`buildEngineLine`), so a printed "1 cargo tank" would only sit unseen behind a per-package weight note.
  if (l.packageCount != null && !isVehiclePackaging(form.packageType)) form.packageCount = String(l.packageCount);
  if (l.grossWeightLb != null) {
    form.grossWeightValue = String(l.grossWeightLb);
    form.grossWeightUnit = "lb";
  }
  // Limited Quantity: both readers must have read the notation (the shared rule).
  form.isLimitedQuantity = l.limitedQuantity.declared;
  return { form, notes };
}

export type PlacardNotProposedReason =
  | { kind: "retake"; pages: number[]; reason: RetakeReason }
  | { kind: "needs_person"; reasons: NeedsPersonReason[] }
  | { kind: "line_without_product"; lines: number[] }
  | { kind: "line_only_pass_b"; lines: number[] }
  | { kind: "combustible_election"; lines: number[] };

export type StopPlacardDecision =
  | { kind: "no_hazmat" }
  | { kind: "propose"; engineLines: Record<string, unknown>[]; equipmentType: string }
  | { kind: "not_proposed"; why: PlacardNotProposedReason };

export interface StopPlacardInput {
  verdict: StopReadVerdict;
  /** `readBolLines` of the read; null when the read did not parse (the verdict then says `not_read`). */
  lines: ReadBolLines | null;
  /** The dataset's products for the read's `hmtRef`s (`productsByRef`). */
  products: readonly HazmatProduct[];
  /** The trailer's `trailer_type` (fleet vocabulary); null when the load has no trailer on file. */
  trailerType: string | null;
}

export function stopPlacardDecision(input: StopPlacardInput): StopPlacardDecision {
  const { verdict, lines } = input;
  // A read that says "no hazmat line" proposes nothing — but only once it is accepted: an unaccepted read's
  // "nothing hazardous" is as unchecked as its lines would be.
  if (verdict.kind === "retake") return { kind: "not_proposed", why: { kind: "retake", pages: verdict.pages, reason: verdict.reason } };
  if (verdict.kind === "needs_person") return { kind: "not_proposed", why: { kind: "needs_person", reasons: verdict.reasons } };
  if (!lines) return { kind: "not_proposed", why: { kind: "needs_person", reasons: ["not_read"] } };
  if (lines.noHazmat || lines.lines.length === 0) return { kind: "no_hazmat" };

  const byRef = new Map(input.products.map((p) => [p.hmtRef, p]));
  const productOf = (l: ReadBolLine): HazmatProduct | null => (l.product ? byRef.get(l.product.hmtRef) ?? null : null);
  const without = lines.lines.filter((l) => !productOf(l)).map((l) => l.index);
  if (without.length) return { kind: "not_proposed", why: { kind: "line_without_product", lines: without } };
  const passBOnly = lines.lines.filter((l) => l.onlyPassB || l.product?.via === "passB_only").map((l) => l.index);
  if (passBOnly.length) return { kind: "not_proposed", why: { kind: "line_only_pass_b", lines: passBOnly } };
  const combustible = lines.lines.filter((l) => l.saysCombustible).map((l) => l.index);
  if (combustible.length) return { kind: "not_proposed", why: { kind: "combustible_election", lines: combustible } };

  const equipmentType = equipmentFromTrailerType(input.trailerType);
  const forms = lines.lines.map((l) => readLineForm(l, productOf(l), equipmentType).form);
  return { kind: "propose", engineLines: buildEngineLines(forms, equipmentType), equipmentType };
}
