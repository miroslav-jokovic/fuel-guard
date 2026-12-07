import { describe, expect, it } from "vitest";
import { emptyRepairBill, type RepairBillLine } from "./repairBillContract.js";
import { moneyCents, repairBillArithmetic } from "./repairBillArithmetic.js";

const line = (amount: string | null, kind: RepairBillLine["kind"] = "labor"): RepairBillLine =>
  ({ kind, description: null, partNumber: null, quantity: null, unitPrice: null, amount });
const bill = (lines: RepairBillLine[], total: string | null, subtotal: string | null = null) =>
  ({ ...emptyRepairBill(), lines, total, subtotal });

describe("moneyCents", () => {
  it.each([
    ["451.20", 45120], ["$1,234.56", 123456], ["$ 1,234.5", 123450], ["0.99", 99], ["25", 2500],
    ["-25.00", -2500], ["25.00-", -2500], ["(25.00)", -2500], ["25.00 CR", -2500], ["-$25.00", -2500], ["$-25.00", -2500],
  ])("reads %s as %i cents", (printed, cents) => {
    expect(moneyCents(printed)).toBe(cents);
  });

  it.each([null, "", "N/A", "1,23", "12,34,567", "1.234", "1.2.3", "--25", "$12a", "twelve"])("refuses %s as money", (printed) => {
    expect(moneyCents(printed)).toBeNull();
  });
});

describe("repairBillArithmetic", () => {
  it("adds up when labor, parts, a fee and tax reach the total", () => {
    const r = repairBillArithmetic(bill([line("200.00"), line("180.50", "part"), line("12.00", "fee"), line("58.70", "tax")], "$451.20"));
    expect(r).toMatchObject({ verdict: "adds_up", linesCents: 45120, totalCents: 45120 });
  });

  it("subtracts a discount printed without a sign, and one printed with a sign, once", () => {
    expect(repairBillArithmetic(bill([line("100.00"), line("10.00", "discount")], "90.00")).verdict).toBe("adds_up");
    expect(repairBillArithmetic(bill([line("100.00"), line("(10.00)", "discount")], "90.00")).verdict).toBe("adds_up");
  });

  it("allows one cent per printed line, and no more", () => {
    const lines = [line("33.33"), line("33.33"), line("33.33")];
    expect(repairBillArithmetic(bill(lines, "100.02")).verdict).toBe("adds_up"); // 99.99 vs 100.02: 3 cents, 3 lines
    expect(repairBillArithmetic(bill(lines, "100.03"))).toMatchObject({ verdict: "does_not_add_up", reason: "lines_differ_from_total", toleranceCents: 3 });
  });

  it("does not add up when a line is missing from what was read", () => {
    expect(repairBillArithmetic(bill([line("200.00")], "451.20")).verdict).toBe("does_not_add_up");
  });

  it("cannot tell when the tax is printed outside the lines (subtotal equals the lines, total above it, no tax line)", () => {
    expect(repairBillArithmetic(bill([line("200.00"), line("100.00", "part")], "321.00", "300.00")))
      .toMatchObject({ verdict: "cannot_tell", reason: "tax_outside_lines" });
  });

  it("does not add up when a tax line is read and the total still differs from the subtotal's sum", () => {
    expect(repairBillArithmetic(bill([line("200.00"), line("10.00", "tax")], "321.00", "200.00")).verdict).toBe("does_not_add_up");
  });

  it.each([
    ["no_total", bill([line("10.00")], null)],
    ["total_not_money", bill([line("10.00")], "see attached")],
    ["no_line_amounts", bill([], "10.00")],
    ["no_line_amounts", bill([line(null), line("  ")], "10.00")],
    ["line_amount_not_money", bill([line("1O.00")], "10.00")],
  ] as const)("cannot tell: %s", (reason, b) => {
    expect(repairBillArithmetic(b)).toMatchObject({ verdict: "cannot_tell", reason });
  });

  it("adds nothing for a line printed without an amount (a job header, an unpriced part)", () => {
    expect(repairBillArithmetic(bill([line(null), line("320.00"), line(null, "part"), line("62.06", "part")], "382.06")).verdict).toBe("adds_up");
  });

  it("does not add up when the reader dropped an amount that was printed: the lines fall short", () => {
    expect(repairBillArithmetic(bill([line("320.00"), line(null, "part")], "382.06")).verdict).toBe("does_not_add_up");
  });

  it("names the line that stopped the sum", () => {
    expect(repairBillArithmetic(bill([line("10.00"), line("ten")], "20.00")).line).toBe(1);
  });

  it("adds up a credit: negative lines to a negative total", () => {
    expect(repairBillArithmetic(bill([line("-50.00", "part"), line("-4.00", "tax")], "(54.00)")).verdict).toBe("adds_up");
  });
});
