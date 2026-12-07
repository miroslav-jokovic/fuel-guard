import { describe, expect, it } from "vitest";
import { emptyRepairBill, type RepairBill } from "@silvicom/shared";
import { makeAnonymiser, type RepairBillAnswer } from "./corpus.js";
import { printedDay, scoreRead, summarise } from "./score.js";

const anon = makeAnonymiser("a-test-key-that-is-long-enough");
const answer: RepairBillAnswer = {
  unit_kind: "truck", unit: anon.unit("848"), vendor_location: anon.vendorLocation("vl1"), invoice_number: anon.invoiceNumber("INV-1001"),
  invoice_date: "2026-10-16", amount: 451.2, components: ["013-001-001"], work_order_invoices: 1,
};
const line = (amount: string, kind: RepairBill["lines"][number]["kind"] = "labor") =>
  ({ kind, description: null, partNumber: null, quantity: null, unitPrice: null, amount });
const read = (over: Partial<RepairBill> = {}): RepairBill => ({
  ...emptyRepairBill(),
  invoiceNumber: "inv 1001",
  invoiceDate: "10/16/2026",
  total: "$451.20",
  unit: { unitNumber: "848", vin: null, odometer: null },
  lines: [line("400.00"), line("51.20", "tax")],
  ...over,
});

describe("printedDay", () => {
  it.each([
    ["10/16/2026", "2026-10-16"], ["10-16-26", "2026-10-16"], ["2026-10-16", "2026-10-16"], ["Oct 16, 2026", "2026-10-16"],
    ["October 16 2026", "2026-10-16"], ["16-Oct-2026", "2026-10-16"], ["Sept 3, 2026", "2026-09-03"], ["10/16/2026 2:14 PM", "2026-10-16"],
  ])("reads %s as %s", (printed, iso) => {
    expect(printedDay(printed)).toBe(iso);
  });

  it.each([null, "", "16/10/2026", "02/30/2026", "yesterday"])("does not read %s as a day", (printed) => {
    expect(printedDay(printed)).toBeNull();
  });
});

describe("scoreRead", () => {
  it("matches every field of a bill read as the person typed it", () => {
    expect(scoreRead(read(), answer, anon)).toEqual({
      fields: { invoice_number: "match", invoice_date: "match", total: "match", unit: "match" },
      arithmetic: "adds_up", arithmeticReason: "adds_up", addsUpOnWrongTotal: false, title: null,
    });
  });

  it("scores a printed unit with a prefix as a miss (normalising it is RW-B2's ruling)", () => {
    expect(scoreRead(read({ unit: { unitNumber: "#848", vin: null, odometer: null } }), answer, anon).fields.unit).toBe("differs");
  });

  it("tells 'read nothing' from 'read something else'", () => {
    const s = scoreRead(read({ invoiceNumber: null, total: "$450.20", unit: null }), answer, anon);
    expect(s.fields).toMatchObject({ invoice_number: "not_read", total: "differs", unit: "not_read" });
  });

  it("flags a bill that adds up on a total that is not the person's", () => {
    const s = scoreRead(read({ total: "$451.00", lines: [line("451.00")] }), answer, anon);
    expect(s).toMatchObject({ arithmetic: "adds_up", addsUpOnWrongTotal: true });
  });
});

describe("summarise", () => {
  it("counts each outcome and rates a field as matches over every bill", () => {
    const sum = summarise([scoreRead(read(), answer, anon), scoreRead(read({ total: null }), answer, anon)]);
    expect(sum.fields.total).toEqual({ match: 1, differs: 0, not_read: 1, rate: 0.5 });
    expect(sum.arithmetic).toEqual({ adds_up: 1, does_not_add_up: 0, cannot_tell: 1 });
    expect(sum.addsUpAndTotalRight).toBe(1);
  });
});
