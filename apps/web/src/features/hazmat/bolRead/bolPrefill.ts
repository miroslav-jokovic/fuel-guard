import {
  hmtRefsOfEvidence,
  isVehiclePackaging,
  packageTypeSpec,
  readBolLines,
  valuesAgree,
  type HazmatProduct,
  type ReadBolLine,
  type ReadFieldJudgement,
  type ReadResponse,
} from "@silvicom/shared";
import { declaresLimitedQuantity } from "@hazmat/engine";
import { emptyLine, type CalcLineForm } from "../calcModel";
import { noHazmatEvidence, type NoHazmatEvidence } from "./bolNoHazmat";
import { changedFrom, fieldPending, readingChoices, type Acted } from "./bolReview";

/**
 * A finished BOL read → the Placard calculator's lines, each field with the state the dispatcher sees
 * (DOCUMENT-READER-PLAN §7A N6, Step 3.3; D-DR4). This is the consumer adapter `fieldEvidenceContract.ts`
 * names: the reading module says what each witness read; this decides what the form shows.
 *
 * What it never does, each for a reason the plan or the hazmat plan already gives:
 *   - It never picks a product. A line's product is the one the Hazardous Materials Table itself named for
 *     what was printed (`hmtWitness.ts`, the extractor's locked `resolveHmtLine`), looked up by that exact
 *     `hmtRef` — no search, no nearest match (H6). A line the table refused, or whose ref the calculator's
 *     dataset does not hold, comes in with no product and the reason, so Calculate cannot use it unseen.
 *   - It never makes a field *Read*. The state is the evidence's `status` (D-DR17: only independent
 *     agreement under the acceptance rule may say *Read*; today nothing does until graduation, D-DR5).
 *     `agree` and `rowBacked` say what the witnesses found, so a person can tell "both readers say 6, and
 *     the OCR found 6 on that row" from "the readers say 6 and 9".
 *   - It never sets the §173.150(f) combustible election. The paper saying "Combustible liquid" is the
 *     offeror's statement, and the calculator leaves the election to a person (D1), as the extractor does
 *     (`mapBolLines.ts`); the line says so in a note instead.
 *   - It sets Limited Quantity only when BOTH readers read the notation, as the extractor requires
 *     (`extract.ts`): a wrong LQ is the one reading error that could UNDER-placard. The engine still checks
 *     the claim against HMT column 8A and the 66-lb cap.
 *   - It fills nothing the form does not show. The calculator no longer asks a line's net quantity (its
 *     header: the placard ladder runs on gross pounds, and the field double-asked the packaging), so a read
 *     quantity would reach the engine as a value nobody could see or correct; the line keeps the blank,
 *     unknown quantity the manual form sends.
 *
 * Template lines a shipper pre-prints with no count, weight or quantity (`classifyLineLoadState`) are left
 * out and listed, as the extractor treats them; a person adds one back if it is aboard.
 */

/** The calculator fields a read can fill. */
export type PrefillKey = "product" | "packageType" | "packageCount" | "grossWeight" | "limitedQuantity";

/** One field as the shared reader judged it (`ReadFieldJudgement`), plus the reason the screen gives. */
export interface PrefillField extends ReadFieldJudgement {
  /** Why the field is blank or needs a person, in words for the screen; null when there is nothing to say. */
  reason: string | null;
}

export interface PrefillLine {
  /** The line's index in the read (`hazmat.lines[n]`). */
  index: number;
  /** The description as printed, for the person checking it against the page. */
  printed: string;
  form: CalcLineForm;
  fields: Record<PrefillKey, PrefillField>;
  /** Things a person must decide that the form cannot hold (the combustible election, a line one reader missed). */
  notes: string[];
}

export interface BolPrefill {
  lines: PrefillLine[];
  /** Printed lines with no count, weight or quantity: left out, listed so a person can add one back. */
  notLoaded: string[];
  /** "yes" when the paper lists non-hazardous freight too (§172.201(a)(1)); otherwise "" — not sure, never "no". */
  otherFreight: "" | "yes";
  /**
   * Neither reader read a hazmat line on the paper — not pass A, and not a line only pass B saw. The paper is
   * then not a hazmat shipping paper as far as the read can tell, and the screen says so instead of filling
   * nothing in silence. The owner's first production read (2026-10-13) was a produce BOL; the screen showed
   * "Every check passed" — the paper audit's hazmat rules passing over zero lines — and no products, so it
   * read as a hazmat BOL that had somehow failed to fill.
   */
  noHazmat: boolean;
  /**
   * Whether the second reader's document is in the evidence. Without it "no hazmat line" is one model's word
   * (pass B refused or failed, executeRead.ts), and the screen must not say both readers looked.
   */
  bothReaders: boolean;
  /** When `noHazmat`, what backs it beyond the readers and what does not (bolNoHazmat.ts); otherwise null. */
  noHazmatEvidence: NoHazmatEvidence | null;
  /** The non-hazardous lines the paper prints, as read, for the no-hazmat sentence. */
  otherLines: string[];
}

/**
 * The words for `resolveHmtLine`'s refusal reasons (`ResolveLineFailureReason`, @hazmat/data — which the
 * web cannot import, hence the plain record). A reason added there and not here is shown as its code.
 */
const TABLE_REASONS: Record<string, string> = {
  id_missing: "No UN/NA number was read on this line.",
  id_prefix_ambiguous: "The number has no UN or NA in front, and the shipping name does not say which of the two it is.",
  id_not_found: "The UN/NA number is not in the Hazardous Materials Table.",
  psn_no_match: "The shipping name does not match this UN/NA number.",
  psn_ambiguous: "More than one table entry fits this number and name.",
  pg_required_ambiguous: "This entry has more than one packing group and the paper's does not pick one.",
  class_mismatch: "The hazard class does not belong to this UN/NA number.",
};

/** The `hmtRef` the table named for each line — what the calculator asks `GET /hazmat/products?refs=` for. */
export function hmtRefsOf(read: ReadResponse): string[] {
  return hmtRefsOfEvidence(read.evidence);
}

/**
 * Null when the read is not finished or its document does not parse — the caller shows the read failed. The
 * reading itself is `readBolLines` (packages/shared, W6): the same one the driver-stop placard proposal uses,
 * so the calculator and the proposal cannot disagree on a line's product or its Limited Quantity. What stays
 * here is the calculator's: its form, and the words under each field.
 */
export function bolPrefill(read: ReadResponse, products: readonly HazmatProduct[], equipmentType: string): BolPrefill | null {
  const lines = readBolLines(read, { declaresLimitedQuantity });
  if (!lines) return null;
  const byRef = new Map(products.map((p) => [p.hmtRef, p]));
  return {
    lines: lines.lines.map((l) => prefillLine(l, byRef, equipmentType)),
    notLoaded: lines.notLoaded,
    otherFreight: lines.otherLines.length > 0 ? "yes" : "",
    noHazmat: lines.noHazmat,
    bothReaders: lines.bothReaders,
    noHazmatEvidence: lines.noHazmat ? noHazmatEvidence(read) : null,
    otherLines: lines.otherLines,
  };
}

function prefillLine(l: ReadBolLine, byRef: Map<string, HazmatProduct>, equipmentType: string): PrefillLine {
  const form = emptyLine(equipmentType);
  const notes: string[] = [];
  if (l.onlyPassB) notes.push("Only one of the two readers saw this line. Check it against the page.");

  // Product: the table's own row for what was printed, or nothing. Where only pass B's reading fits the table
  // (RC3, e.g. UN3254 / UN3264 under one printed name), that product is filled and still waits on a person.
  const product = l.product ? byRef.get(l.product.hmtRef) ?? null : null;
  form.product = product;
  const { ids, verdict } = l;
  // Q-RC7: the page itself settled the split (idWitness.ts) — the printed row shows the number the table fits. The
  // paper audit then judges the line as that number; the form still asks for one click, as for a count the page's
  // figures back (owner, 2026-10-15: "keep the click").
  const pageShows = l.settledId !== null && product && valuesAgree(l.settledId, product.idLabel);
  const productReason = pageShows
    ? `The two readers read the number as ${String(ids[0] ?? "?")} and ${String(ids[1] ?? "?")}; the page scan shows ${product.idLabel} on this line, and only it fits the printed name and class in the Hazardous Materials Table. Check the number on the page.`
    : l.product?.via === "passB_only" && product
    ? `The two readers read the number as ${String(ids[0] ?? "?")} and ${String(ids[1] ?? "?")}; only ${product.idLabel} fits the printed name and class in the Hazardous Materials Table, so it is filled in. Check the number on the page.`
    : product ? null
    : verdict && !verdict.consistent ? TABLE_REASONS[verdict.reason] ?? verdict.reason
    : verdict?.consistent ? "The calculator's hazmat dataset does not hold this table entry; choose the product."
    : "No UN/NA number was checked against the table; choose the product.";
  if (l.saysCombustible) {
    notes.push("The paper says Combustible liquid. Tick the §173.150(f) reclassification only if the shipper made that election.");
  }

  // Package type: the shared reading of the printed phrase; an unknown phrase leaves the equipment's default.
  if (l.packageType) form.packageType = l.packageType;
  const packageReason = l.packaging && !l.packageType ? `"${l.packaging}" is not a package type the calculator knows; choose one.` : null;

  // A tank is the packaging itself: the form hides the count there and the engine never takes one
  // (`buildEngineLine`), so a printed "1 cargo tank" would only sit unseen behind a per-package weight note.
  if (l.packageCount != null && !isVehiclePackaging(form.packageType)) form.packageCount = String(l.packageCount);

  if (l.grossWeightLb != null) {
    form.grossWeightValue = String(l.grossWeightLb);
    form.grossWeightUnit = "lb";
  }

  // Limited Quantity: both readers must have read the notation (the shared rule).
  form.isLimitedQuantity = l.limitedQuantity.declared;
  const { passA: lqA, passB: lqB } = l.limitedQuantity;
  const lqReason = lqA !== lqB && (lqA || lqB) ? "Only one reader read a Limited Quantity notation, so it is not ticked." : null;

  return {
    index: l.index,
    printed: l.printed,
    form,
    notes,
    fields: {
      product: { ...l.fields.product, reason: productReason },
      packageType: { ...l.fields.packageType, reason: packageReason },
      packageCount: { ...l.fields.packageCount, reason: null },
      grossWeight: { ...l.fields.grossWeight, reason: null },
      limitedQuantity: { ...l.fields.limitedQuantity, reason: lqReason },
    },
  };
}

// ── what the form shows under each filled field ───────────────────────────────────────────────────────

export type NoteTone = "neutral" | "warning" | "success";
export interface FieldNote {
  text: string;
  tone: NoteTone;
  /** Calculate waits on a person here (bolReview.ts, D-DR24). */
  pending?: boolean;
  /** The note offers a confirm — not for a line with no product, which needs one chosen. */
  confirmable?: boolean;
  /** The confirm's words: the value it confirms, as the form holds it ("Yes, the page says UN3264"). */
  confirmLabel?: string;
  /** The readings a person can pick in one click — a disputed count or weight only. */
  choices?: number[];
  /** The one of `choices` the page's own figures back, shown first — still a person's click (owner, 2026-10-15). */
  backed?: number;
}

const shown = (v: unknown): string =>
  v == null || v === "" ? "nothing" : Array.isArray(v) ? (v.length ? v.join(", ") : "nothing") : typeof v === "number" ? v.toLocaleString("en-US") : String(v);

/**
 * One sentence under a filled field: what the witnesses found, in the dispatcher's words. A warning is what
 * a person must look at — the readers disagree, only one read it, or the reason it is blank; the neutral
 * note says where the value came from without asking for anything the panel's callout has not already asked.
 * Once the person changes the value, the reader's account no longer describes it, so the note says so.
 */
export function fieldNote(field: PrefillField, changed: boolean, checked = false): FieldNote {
  if (changed) return { text: "Changed by you.", tone: "neutral" };
  if (checked) return { text: "Checked against the page by you.", tone: "neutral" };
  if (field.reason) return { text: field.reason, tone: "warning" };
  if (field.state === "not_read") return { text: "Not read on the BOL. Enter it if the paper shows it.", tone: "neutral" };
  if (field.agree === false) {
    const pairs = field.readings.map(([a, b]) => `${shown(a)} or ${shown(b)}`).join("; ");
    const backed = field.witnessed != null ? ` The page's own figures back ${shown(field.witnessed)}.` : "";
    return { text: `The two readers disagree: ${pairs}.${backed} Check the page.`, tone: "warning" };
  }
  if (field.agree === null) return { text: "Only one reader read this. Check it against the page.", tone: "warning" };
  if (field.sumBacked === false) {
    return { text: "Both readers read this, but the weights on this BOL do not add up to its printed total. Check the page.", tone: "warning" };
  }
  if (field.state === "read") return { text: "Read from the BOL.", tone: "success" };
  const found = [field.rowBacked && "found on the line's printed row", field.sumBacked && "adds up to the BOL's total"].filter(Boolean);
  return { text: ["From the BOL · both readers agree", ...found].join(" · "), tone: "neutral" };
}

/**
 * What the confirm button says: the value it confirms, so the question answers itself. "Matches the page"
 * named no value, and the owner could not tell what it did (2026-10-19).
 */
function confirmLabelOf(key: PrefillKey, l: CalcLineForm): string {
  switch (key) {
    case "product": return `Yes, the page says ${l.product?.idLabel ?? "this"}`;
    case "packageType": return `Yes, the page says ${packageTypeSpec(l.packageType)?.label.toLowerCase() ?? "this"}`;
    case "packageCount": return `Yes, the page says ${l.packageCount.trim() || "no count"}`;
    case "grossWeight": return `Yes, the page says ${l.grossWeightValue.trim() ? `${Number(l.grossWeightValue).toLocaleString("en-US")} ${l.grossWeightUnit}` : "no weight"}`;
    case "limitedQuantity": return l.isLimitedQuantity ? "Yes, the page says Limited Quantity" : "Yes, the page has no Limited Quantity mark";
  }
}

export interface BolLineView {
  printed: string;
  notes: string[];
  fields: Record<PrefillKey, FieldNote>;
}

/**
 * A prefilled line as it stands now: its notes, and each field's note against the value the read put there
 * — with what Calculate still waits on (D-DR24) and, for a disputed count or weight, the readings to pick.
 */
export function bolLineView(prefill: PrefillLine, current: CalcLineForm, acted: Acted = new Map()): BolLineView {
  const fields = Object.fromEntries(
    (Object.keys(prefill.fields) as PrefillKey[]).map((k) => {
      const note = fieldNote(prefill.fields[k], changedFrom(prefill, current, k), acted.get(prefill)?.has(k) ?? false);
      const pending = fieldPending(prefill, current, k, acted);
      const choices = pending ? readingChoices(prefill.fields[k], k) : [];
      const w = prefill.fields[k].witnessed;
      const backed = typeof w === "number" && choices.includes(w) ? w : undefined;
      const ordered = backed === undefined ? choices : [backed, ...choices.filter((v) => v !== backed)];
      // A disputed count or weight offers its readings, and picking one — the form's own included — is the act;
      // a second "yes" beside them asked the same question in words nobody could place (owner, 2026-10-19).
      const confirmable = pending && ordered.length === 0 && !(k === "product" && current.product === null);
      return [k, { ...note, ...(pending ? { pending, confirmable, tone: "warning" as const } : {}), ...(confirmable ? { confirmLabel: confirmLabelOf(k, current) } : {}), ...(ordered.length ? { choices: ordered } : {}), ...(backed !== undefined ? { backed } : {}) }];
    }),
  ) as Record<PrefillKey, FieldNote>;
  return { printed: prefill.printed, notes: prefill.notes, fields };
}
