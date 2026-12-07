import { describe, expect, it } from "vitest";
import { fixtureFromBill, makeAnonymiser, normalInvoiceNumber, type BillForCorpus } from "./corpus.js";

const KEY = "a-test-key-that-is-long-enough";
const anon = makeAnonymiser(KEY);
const SHA = "a".repeat(64);

const bill = (over: Partial<BillForCorpus> = {}): BillForCorpus => ({
  invoiceId: "inv1",
  invoiceNumber: "INV-0045 12",
  invoiceDate: "2026-11-03T00:00:00+00:00",
  amount: 451.2,
  vendorLocationId: "vl1",
  invoicesOnWorkOrder: 1,
  unit: { number: "848", kind: "truck" },
  componentCodes: ["013-001-001", "TOW-000-000"],
  files: { state: "read", files: [{ index: 0, contentType: "application/pdf", format: "pdf", bytes: 1000, sha256: SHA }] },
  ...over,
});

describe("normalInvoiceNumber", () => {
  it("drops case, spaces, # and dashes, so one invoice typed two ways is one number", () => {
    expect(normalInvoiceNumber("inv # 0045-12")).toBe("INV004512");
    expect(normalInvoiceNumber("INV004512")).toBe("INV004512");
  });
});

describe("makeAnonymiser", () => {
  it("refuses a key too short to be a secret", () => {
    expect(() => makeAnonymiser("short")).toThrow();
  });

  it("gives the same pseudonym for the same value and key, and a different one under another key", () => {
    expect(anon.unit("848")).toBe(makeAnonymiser(KEY).unit(" 848 "));
    expect(anon.unit("848")).not.toBe(makeAnonymiser(`${KEY}-other`).unit("848"));
  });

  it("pseudonymises an invoice number by its normal form", () => {
    expect(anon.invoiceNumber("inv # 0045-12")).toBe(anon.invoiceNumber("INV004512"));
    expect(anon.invoiceNumber("INV004512")).not.toBe(anon.invoiceNumber("INV004513"));
  });

  it("keeps kinds apart: a unit and a vendor store with the same text get unrelated pseudonyms", () => {
    expect(anon.unit("123").slice(1)).not.toBe(anon.vendorLocation("123").slice(2));
  });
});

describe("fixtureFromBill", () => {
  it("writes the answer anonymised, with the amount, the day and sorted component codes kept", () => {
    const out = fixtureFromBill(bill(), anon);
    if (!("fixture" in out)) throw new Error(`excluded: ${out.excluded}`);
    expect(out.fixture.answer).toEqual({
      unit_kind: "truck",
      unit: anon.unit("848"),
      vendor_location: anon.vendorLocation("vl1"),
      invoice_number: anon.invoiceNumber("INV-0045 12"),
      invoice_date: "2026-11-03",
      amount: 451.2,
      components: ["013-001-001", "TOW-000-000"],
      work_order_invoices: 1,
    });
    expect(out.fixture.input.files).toEqual([{ file: `${out.fixture.name}-0.pdf`, format: "pdf", content_type: "application/pdf", bytes: 1000, sha256: SHA }]);
    expect(JSON.stringify(out.fixture)).not.toMatch(/848|inv1|vl1|0045/);
  });

  it("keeps only the files document-reading can take", () => {
    const files: BillForCorpus["files"] = { state: "read", files: [
      { index: 0, contentType: "text/html", format: null, bytes: 50, sha256: "b".repeat(64) },
      { index: 1, contentType: "image/jpeg", format: "jpeg", bytes: 900, sha256: SHA },
    ] };
    const out = fixtureFromBill(bill({ files }), anon);
    if (!("fixture" in out)) throw new Error(`excluded: ${out.excluded}`);
    expect(out.fixture.input.files.map((f) => f.file)).toEqual([`${out.fixture.name}-1.jpg`]);
  });

  it.each([
    ["no_file", { files: { state: "read", files: [] } }],
    ["no_readable_file", { files: { state: "read", files: [{ index: 0, contentType: "text/html", format: null, bytes: 5, sha256: SHA }] } }],
    ["file_unreachable", { files: { state: "unreachable" } }],
    ["file_too_large", { files: { state: "too_large" } }],
    ["no_unit", { unit: { number: null, kind: null } }],
    ["no_vendor_location", { vendorLocationId: null }],
    ["no_amount", { amount: null }],
    ["no_amount", { invoiceNumber: null }],
    ["component_unknown", { componentCodes: ["013-001-001", null] }],
    ["component_unknown", { componentCodes: [] }],
  ] as Array<[string, Partial<BillForCorpus>]>)("leaves a bill out as %s", (reason, over) => {
    expect(fixtureFromBill(bill(over), anon)).toEqual({ excluded: reason });
  });
});
