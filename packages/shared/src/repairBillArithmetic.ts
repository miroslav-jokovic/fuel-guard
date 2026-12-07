import type { RepairBill } from "./repairBillContract.js";

/**
 * Does a shop's bill add up? (REPAIR-WORKER-PLAN D-RW29 A1, RW-B1.) The code witness on a repair bill's money: the
 * reader transcribes amounts as printed (`repairBillContract.ts`), and this decides — in cents, with no model —
 * whether the lines reach the printed total. `arithmeticWitness` cannot do it: it is the bill of lading's weight and
 * count witness (`document-reading/evidence/arithmeticWitness.ts`), which is why this is new.
 *
 * The rule: charges + fees + tax + tow − discounts = total, within one cent per printed line (each printed line may
 * round its own extension by half a cent either way). Three answers, and only `adds_up` may be drafted without a
 * hand-off (D-RW29 A1):
 *   · `adds_up` — every line and the total read as money, and they agree.
 *   · `does_not_add_up` — they all read as money and they do not agree, with no printed explanation.
 *   · `cannot_tell` — something the sum needs is missing or is not money (no total, no line with an amount, an
 *     amount that is not money), or the bill itself says why the lines fall short: a subtotal that equals the lines
 *     and a total above it with no tax line means a tax or fee printed outside the lines, which this cannot see.
 *
 * A line read with NO amount adds nothing: bills print job headers and parts without an extended price (measured on
 * the RW-B0 corpus, 2026-12-07: four of five sampled bills had one). That is safe for the verdict's direction — an
 * amount the reader dropped can only leave the lines short of the total, which is `does_not_add_up`, never a false
 * `adds_up`. An amount that IS printed but is not money still stops the sum (`line_amount_not_money`).
 *
 * Signs: an amount printed negative (`-25.00`, `25.00-`, `(25.00)`, `25.00 CR`) counts negative whatever its kind; a
 * `discount` line printed without a sign still subtracts, because shops print discounts both ways.
 */

export type RepairBillArithmeticVerdict = "adds_up" | "does_not_add_up" | "cannot_tell";
export type RepairBillArithmeticReason =
  | "adds_up"
  | "lines_differ_from_total"
  | "no_total"
  | "total_not_money"
  | "no_line_amounts"
  | "line_amount_not_money"
  | "tax_outside_lines";

export interface RepairBillArithmetic {
  verdict: RepairBillArithmeticVerdict;
  reason: RepairBillArithmeticReason;
  /** The lines' signed sum in cents; null when a line could not be read as money. */
  linesCents: number | null;
  /** The printed total in cents; null when there is none or it is not money. */
  totalCents: number | null;
  /** How far apart the two may be and still add up: one cent per printed line (with or without an amount). */
  toleranceCents: number;
  /** The 0-based index of the first line that stopped the sum, when one did. */
  line?: number;
}

const MONEY = /^\d+(?:\.\d{1,2})?$/;
/** Commas only as thousands separators: `1,234.56` yes, `1,23` (a European decimal) and `12,34,567` no. */
const THOUSANDS = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/;

/**
 * A printed amount in cents, or null when it is not plainly money. Accepts `$`, thousands commas, spaces, a leading
 * or trailing minus, brackets and a trailing `CR`; refuses anything else (letters, two decimal points, a third
 * decimal digit), because guessing what a smudge meant is the reader's error, not arithmetic.
 */
export function moneyCents(printed: string | null | undefined): number | null {
  if (printed === null || printed === undefined) return null;
  let s = printed.trim().toUpperCase().replace(/\s+/g, "");
  if (s === "") return null;
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) { negative = true; s = s.slice(1, -1); }
  if (s.endsWith("CR")) { negative = true; s = s.slice(0, -2); }
  // "-$25.00" and "$-25.00" are both printed; one minus, in either place, wherever the dollar sign sits.
  let minuses = 0;
  while (s.startsWith("-") || s.startsWith("$")) { if (s[0] === "-") minuses += 1; s = s.slice(1); }
  if (s.endsWith("-")) { minuses += 1; s = s.slice(0, -1); }
  if (minuses > 1) return null;
  if (minuses === 1) negative = !negative;
  if (s.includes(",")) {
    if (!THOUSANDS.test(s)) return null;
    s = s.replace(/,/g, "");
  }
  if (!MONEY.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return negative ? -cents : cents;
}

export function repairBillArithmetic(bill: Pick<RepairBill, "lines" | "subtotal" | "total">): RepairBillArithmetic {
  const toleranceCents = Math.max(1, bill.lines.length);
  const base = { linesCents: null, totalCents: null, toleranceCents } as const;
  if (bill.total === null || bill.total.trim() === "") return { ...base, verdict: "cannot_tell", reason: "no_total" };
  const totalCents = moneyCents(bill.total);
  if (totalCents === null) return { ...base, verdict: "cannot_tell", reason: "total_not_money" };
  const priced = bill.lines.filter((l) => l.amount !== null && l.amount.trim() !== "").length;
  if (priced === 0) return { ...base, totalCents, verdict: "cannot_tell", reason: "no_line_amounts" };

  let linesCents = 0;
  for (const [i, line] of bill.lines.entries()) {
    if (line.amount === null || line.amount.trim() === "") continue;
    const c = moneyCents(line.amount);
    if (c === null) return { ...base, totalCents, verdict: "cannot_tell", reason: "line_amount_not_money", line: i };
    linesCents += line.kind === "discount" && c > 0 ? -c : c;
  }

  if (Math.abs(linesCents - totalCents) <= toleranceCents) return { verdict: "adds_up", reason: "adds_up", linesCents, totalCents, toleranceCents };
  const subtotalCents = moneyCents(bill.subtotal);
  const hasTaxLine = bill.lines.some((l) => l.kind === "tax");
  if (subtotalCents !== null && !hasTaxLine && Math.abs(linesCents - subtotalCents) <= toleranceCents && totalCents > subtotalCents) {
    return { verdict: "cannot_tell", reason: "tax_outside_lines", linesCents, totalCents, toleranceCents };
  }
  return { verdict: "does_not_add_up", reason: "lines_differ_from_total", linesCents, totalCents, toleranceCents };
}
