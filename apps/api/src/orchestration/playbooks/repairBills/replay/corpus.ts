// The repair-bills worker's replay corpus (REPAIR-WORKER-PLAN RW-B0, D-RW6, D-RW7): every outside-shop invoice FleetPal
// holds with its scanned bill, beside what a person typed from that bill. The bill is the INPUT; what the person typed
// is the ANSWER KEY. RW-B1 scores the bill read per field against it, RW-B2 the match. Pure: no I/O, no clock —
// `exportCorpus.ts` reads production and FleetPal and calls these.
//
// ── WHAT A FIXTURE IS ────────────────────────────────────────────────────────────────────────────────────
// One invoice on a `WORK_ORDER` purchase order (`fleetpal/bills/corpusReads.ts` says why that is "outside"): its
// files (name, type, SHA-256 — the bytes stay in the gitignored local directory) and the answer — the unit, its
// kind, the vendor store, the invoice number, date and amount, and the VMRS component code of every job on its work
// order. `work_order_invoices` > 1 says the jobs are shared with another invoice on the same work order, so a
// component score on that fixture is about the work order, not this bill alone.
//
// ── THIS REPOSITORY IS PUBLIC, SO A FIXTURE IS ANONYMISED, IN WAYS THE SCORE CANNOT SEE ─────────────────────
// The answer is compared for EQUALITY with what the reader reads and the matcher picks, so each private value is
// replaced by a keyed pseudonym the replay applies to both sides alike (RW-B1's recorder calls the same function on
// the model's read before it writes a recording):
//   · the unit number → `U…` (`unit`); the unit's kind stays (truck | trailer: the matcher asks it).
//   · the vendor store → `VL…`: a FleetPal vendor location id, which is opaque but OURS (the account's).
//   · the invoice number → `N…` of its NORMAL FORM (`normalInvoiceNumber`: upper case, without spaces, `#` and
//     dashes). Equal normal forms stay equal, which is all D-RW5 rung 1's duplicate test and the read's score ask.
//   · the fixture's name → `bill-…` of the FleetPal invoice id, so a re-export rewrites the same file (no churn).
// Kept as they are: the amount and the invoice's calendar day (a shop's charge on a day is no person's data, and
// RW-B1's arithmetic check needs real cents), the unit's kind, and VMRS component CODES (D-FP8: a code is a fact
// about a repair we performed and may be stored; the licensed descriptions never leave `fleetpal/vmrs.ts`).
// Never in a fixture: the PDF, a VIN, a phone, an address, a vendor's name, a person's typed job name, any id but the
// pseudonyms. Those stay in the local directory's private answer file for the person who checks a miss.
// The key is a secret (`ORC_REPLAY_KEY`, else the service-role key), so a pseudonym cannot be reversed from a known
// number. `lint:agent-fixtures` refuses a fixture holding anything shaped like a UUID or a phone number other than the
// placeholder, and reads PLACEHOLDER_PHONE, ANONYMISATION_VERSION and NORTH_AMERICA from this file.
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { FORMAT_EXTENSIONS, SOURCE_FORMATS, type SourceFormat } from "@silvicom/shared";
import { normalBillNumber, VMRS_CODE } from "../../../../modules/fleetpal/index.js";
import { z } from "zod";

/** The one phone number a fixture may hold (none does today; the gate reads it). 555-01XX numbers are fiction. */
export const PLACEHOLDER_PHONE = "+15555550100";
/** The anonymisation this module writes; `lint:agent-fixtures` and the manifest hold the corpus to it. */
export const ANONYMISATION_VERSION = 1;
/** No position may fall in here (the gate reads the box from this file). A bill fixture holds no position at all. */
export const NORTH_AMERICA = { south: 5, north: 84, west: -170, east: -50 } as const;
export const MANIFEST_FILE = "manifest.json";
export const REPAIR_BILLS_FIXTURES_DIR = new URL("../fixtures/", import.meta.url);

/** Why a bill is not in the corpus — every exclusion is counted under one of these in the manifest and the log. */
export const EXCLUSION_REASONS = [
  "no_file",            // FleetPal says the invoice has no attachment
  "no_readable_file",   // every attachment is a format document-reading cannot take (measured: saved web pages)
  "file_unreachable",   // FleetPal or the signed link failed (one bill out, not the corpus)
  "file_too_large",     // over invoiceFiles' MAX_FILE_BYTES
  "no_unit",            // the work order's unit is not one of ours (fleetpal_units unmatched)
  "no_vendor_location", // the purchase order names no vendor store
  "no_amount",          // the person typed no amount, number or date — no answer to score against
  "component_unknown",  // a job's component id FleetPal does not resolve to a code (404)
] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

/**
 * A VMRS code as FleetPal answers it: `032-002-001`, or a company code in the same shape (`TOW-000-000`, measured
 * 2026-12-07 among the corpus's 81 components). The matcher's own (`fleetpal/bills/vmrsPick.ts`), so the answer key
 * and the pick cannot disagree on a code.
 */
export { VMRS_CODE };

const fileSchema = z.object({
  /** The file's name in the local directory (`<fixture>-<index>.<ext>`), never the shop's own file name. */
  file: z.string().regex(/^bill-[0-9a-f]{12}-\d+\.[a-z]{3,4}$/),
  /** What the bytes ARE (`sniffFormat`, document-reading's own test), not what the shop's mail client declared. */
  format: z.enum(SOURCE_FORMATS),
  content_type: z.string().min(3),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

export const repairBillAnswerSchema = z.object({
  unit_kind: z.enum(["truck", "trailer"]),
  unit: z.string().regex(/^U[0-9a-f]{10}$/),
  vendor_location: z.string().regex(/^VL[0-9a-f]{10}$/),
  invoice_number: z.string().regex(/^N[0-9a-f]{10}$/),
  /** The calendar day FleetPal holds for the invoice (YYYY-MM-DD). */
  invoice_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.number().nonnegative(),
  /** Every job on the work order, by VMRS code, sorted (a job without a component is impossible, measured 0 of 326). */
  components: z.array(z.string().regex(VMRS_CODE)).min(1),
  work_order_invoices: z.number().int().min(1),
}).strict();
export type RepairBillAnswer = z.infer<typeof repairBillAnswerSchema>;

export const repairBillFixtureSchema = z.object({
  name: z.string().regex(/^bill-[0-9a-f]{12}$/),
  about: z.string().min(10),
  input: z.object({ files: z.array(fileSchema).min(1) }).strict(),
  /** What a person did with this bill: typed it into FleetPal (every corpus bill is one; hand-off fixtures come later). */
  expect: z.literal("typed_by_person"),
  answer: repairBillAnswerSchema,
  recorded: z.object({ source: z.literal("production"), anonymisation: z.literal(ANONYMISATION_VERSION) }).strict(),
}).strict();
export type RepairBillFixture = z.infer<typeof repairBillFixtureSchema>;

export const repairBillManifestSchema = z.object({
  exported_at: z.string(),
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  anonymisation: z.literal(ANONYMISATION_VERSION),
  /** Invoices in scope before exclusions. */
  invoices: z.number().int().nonnegative(),
  fixtures: z.number().int().nonnegative(),
  excluded: z.partialRecord(z.enum(EXCLUSION_REASONS), z.number().int().positive()),
}).strict();
export type RepairBillManifest = z.infer<typeof repairBillManifestSchema>;

/** Upper case, without spaces, `#` and dashes — "INV # 0045-12" and "inv004512" are one invoice number. */
/** The matcher's normal form (`normalBillNumber`, RW-B2): the answer key and the match compare the same way. */
export const normalInvoiceNumber = normalBillNumber;

export function makeAnonymiser(key: string) {
  if (key.length < 16) throw new Error("the pseudonym key is too short to be a secret");
  const mac = (kind: string, text: string) => createHmac("sha256", key).update(`${kind}:${text}`).digest("hex");
  return {
    fixtureName: (invoiceId: string) => `bill-${mac("invoice", invoiceId).slice(0, 12)}`,
    unit: (unitNumber: string) => `U${mac("unit", unitNumber.trim().toUpperCase()).slice(0, 10)}`,
    vendorLocation: (fleetpalId: string) => `VL${mac("vendor_location", fleetpalId).slice(0, 10)}`,
    invoiceNumber: (raw: string) => `N${mac("invoice_number", normalInvoiceNumber(raw)).slice(0, 10)}`,
  };
}
export type Anonymiser = ReturnType<typeof makeAnonymiser>;

/** One bill as the exporter hands it over: the staged answer plus what FleetPal's files and codes said. */
export interface BillForCorpus {
  invoiceId: string;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  amount: number | null;
  vendorLocationId: string | null;
  invoicesOnWorkOrder: number;
  unit: { number: string | null; kind: "truck" | "trailer" | null };
  /** Each job's VMRS code; null where FleetPal answered 404 for the component. */
  componentCodes: Array<string | null>;
  files: { state: "read"; files: Array<{ index: number; contentType: string; format: SourceFormat | null; bytes: number; sha256: string }> } | { state: "unreachable" | "too_large" };
}

/** A file's name in the private directory: the fixture's name, the attachment's index, the format's own extension. */
export const localFileName = (fixture: string, index: number, format: SourceFormat) => `${fixture}-${index}${FORMAT_EXTENSIONS[format][0]}`;

/** The fixture for one bill, or the reason it is left out. Pure. */
export function fixtureFromBill(bill: BillForCorpus, anon: Anonymiser): { fixture: RepairBillFixture } | { excluded: ExclusionReason } {
  const got = bill.files;
  if (got.state !== "read") return { excluded: got.state === "too_large" ? "file_too_large" : "file_unreachable" };
  if (got.files.length === 0) return { excluded: "no_file" };
  const readable = got.files.flatMap((f) => (f.format ? [{ ...f, format: f.format }] : []));
  if (readable.length === 0) return { excluded: "no_readable_file" };
  if (!bill.unit.number || !bill.unit.kind) return { excluded: "no_unit" };
  if (!bill.vendorLocationId) return { excluded: "no_vendor_location" };
  if (bill.amount === null || !bill.invoiceNumber || !bill.invoiceDate) return { excluded: "no_amount" };
  if (bill.componentCodes.length === 0 || bill.componentCodes.some((c) => c === null || !VMRS_CODE.test(c))) return { excluded: "component_unknown" };
  const name = anon.fixtureName(bill.invoiceId);
  const files = readable.map((f) => ({ file: localFileName(name, f.index, f.format), format: f.format, content_type: f.contentType, bytes: f.bytes, sha256: f.sha256 }));
  const answer: RepairBillAnswer = {
    unit_kind: bill.unit.kind,
    unit: anon.unit(bill.unit.number),
    vendor_location: anon.vendorLocation(bill.vendorLocationId),
    invoice_number: anon.invoiceNumber(bill.invoiceNumber),
    invoice_date: bill.invoiceDate.slice(0, 10),
    amount: bill.amount,
    components: (bill.componentCodes as string[]).slice().sort(),
    work_order_invoices: bill.invoicesOnWorkOrder,
  };
  const jobs = answer.components.length;
  const kinds = [...new Set(files.map((f) => f.format))].join(", ");
  return {
    fixture: repairBillFixtureSchema.parse({
      name,
      about: `Outside repair bill on a ${bill.unit.kind}, ${jobs} job${jobs === 1 ? "" : "s"}, ${files.length} file${files.length === 1 ? "" : "s"} (${kinds})`
        + (answer.work_order_invoices > 1 ? `; its work order carries ${answer.work_order_invoices} invoices` : ""),
      input: { files },
      expect: "typed_by_person",
      answer,
      recorded: { source: "production", anonymisation: ANONYMISATION_VERSION },
    }),
  };
}

/** Every committed fixture, by file name order, parsed. */
export function loadFixtures(dir: URL = REPAIR_BILLS_FIXTURES_DIR): Array<{ file: string; fixture: RepairBillFixture }> {
  return readdirSync(dir).filter((f) => f.endsWith(".json") && f !== MANIFEST_FILE).sort()
    .map((file) => ({ file, fixture: repairBillFixtureSchema.parse(JSON.parse(readFileSync(new URL(file, dir), "utf8"))) }));
}

export function loadManifest(dir: URL = REPAIR_BILLS_FIXTURES_DIR): RepairBillManifest {
  return repairBillManifestSchema.parse(JSON.parse(readFileSync(new URL(MANIFEST_FILE, dir), "utf8")));
}
