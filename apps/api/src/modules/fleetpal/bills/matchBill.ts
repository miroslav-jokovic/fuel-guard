import { foldUnitNumber, normaliseVin, type RepairBill } from "@silvicom/shared";
import { vinCheckDigitHolds } from "./vinCheckDigit.js";

/**
 * Which unit, which FleetPal store, which open paperwork is this bill for? (REPAIR-WORKER-PLAN D-RW5, RW-B2.)
 *
 * A code ladder over what the bill PRINTS (the `repair_bill` read, RW-B1) and what FleetPal HOLDS (the staged
 * tables, read through `matchSources.ts`). No model is asked anything here: the AI's part ended when it
 * transcribed the bill, and every decision below is an exact comparison a person can redo by hand.
 *
 * ── THE ORDER ──────────────────────────────────────────────────────────────────────────────────────
 *   1. Duplicate — the same file already settled (the RW-B3 ledger's SHA-256), or the bill's number already on
 *      an invoice of a PO at the same store. The number check needs the store, so the store rung runs first
 *      and the duplicate verdict still outranks every later one.
 *   2. Unit — a VIN whose check digit holds and that equals exactly one live FleetPal unit's VIN; else a unit
 *      number equal to exactly one live unit's number.
 *   3. Store — by the chain's store number, else the phone (E.164), else street + ZIP.
 *   4. Paperwork — an open work order on that unit with an open WORK_ORDER PO at that store → attach.
 *   5. Nothing open → HAND OFF (`nothing_open`), not "create" as D-RW5 first wrote — see below.
 *
 * ── ⚠ NEVER A GUESS: EVERY "NOT EXACTLY ONE" IS A HAND-OFF, WITH WHAT WAS FOUND ─────────────────────
 * No unit, two units, no store, two stores, two open work orders, a printed number that names other paperwork:
 * each is `hand_off` with its reason and the ids that WERE found, so the person who takes it starts from them.
 * Two rungs that both answer must answer the same: a store number that names one store and a phone that names
 * another is `store_conflict`, not "the first rung wins" — the first rung winning is how a sort order ends up
 * deciding which shop is paid. The replay (RW-B2's acceptance) counts a wrong pick as a failure and a hand-off
 * as a cost; this file is built to trade the second for the first.
 *
 * ── ⚠ RUNG 5 IS A HAND-OFF: ON THE PAST, "NOTHING OPEN" MEANT "WRONG UNIT" ─────────────────────────────
 * Replayed over the 301 read corpus bills against FleetPal as of each invoice's entry (RW-B2 log, 2026-12-07),
 * every one of the 25 bills that found nothing open on its unit at its store had picked the wrong unit (23) or
 * store (2) — 25 wrong work orders had rung 5 created paperwork. 19 of the 23 are a TRAILER repaired while the
 * bill names the TRUCK that pulled it in (its unit number and VIN, both read right). A bill cannot tell those
 * apart, so a bill with nothing open is a person's, with the unit and store it found. Creating paperwork from a
 * bill comes back only with a replay that shows it right (REPAIR-WORKER-PLAN Q-RW-B2, raised with this change).
 *
 * ── WHICH NUMBER IS THE BILL'S ─────────────────────────────────────────────────────────────────────
 * The number the office types into FleetPal as the invoice number is the bill's invoice number when one is
 * printed, and the shop's own work order number when not: measured on the RW-B0 corpus (RW-B1 log, 2026-12-07),
 * 118 Love's bills print no invoice number and the office typed their WORK ORDER number. A printed number that
 * is one of OUR work order or PO numbers is a reference to our paperwork, never the bill's number. Which source
 * was used is returned (`numberFrom`), so the replay scores each and the playbook can treat them differently.
 */

export interface MatchUnit {
  fleetpalId: string;
  number: string | null;
  vin: string | null;
}

export interface MatchStore {
  fleetpalId: string;
  vendorName: string | null;
  name: string | null;
  phone: string | null;
  street: string | null;
  zip: string | null;
}

/** An open work order on the unit that has an open WORK_ORDER PO at the store. */
export interface OpenPaperwork {
  workOrderFleetpalId: string;
  workOrderNumber: string | null;
  workOrderReference: string | null;
  purchaseOrderFleetpalId: string;
  purchaseOrderNumber: string | null;
  purchaseOrderReference: string | null;
}

/** Live units and stores only: an archived unit or store takes no new paperwork. */
export interface BillMatchSources {
  /** The same file (SHA-256) is already settled in the bills ledger (RW-B3). */
  alreadySettled: boolean;
  units: readonly MatchUnit[];
  stores: readonly MatchStore[];
  /** Normal-form numbers of every invoice on a PO at this store. */
  invoiceNumbersAtStore(storeFleetpalId: string): Promise<readonly string[]>;
  openPaperwork(unitFleetpalId: string, storeFleetpalId: string): Promise<readonly OpenPaperwork[]>;
  /** Of these printed numbers, the ones that are one of our work order or PO numbers or references. */
  ourNumbers(printed: readonly string[]): Promise<ReadonlySet<string>>;
}

export const BILL_HAND_OFF_REASONS = [
  "no_store",
  "two_stores",
  "store_conflict",
  "no_bill_number",
  "no_unit",
  "two_units",
  "vin_not_in_fleet",
  "two_open_work_orders",
  "printed_number_elsewhere",
  "nothing_open",
] as const;
export type BillHandOffReason = (typeof BILL_HAND_OFF_REASONS)[number];

export type StoreRung = "store_number" | "phone" | "street_zip";
export type UnitRung = "vin" | "unit_number";
export type BillNumberFrom = "invoice" | "shop_work_order";

export interface BillMatchFound {
  storeFleetpalId?: string;
  storeRung?: StoreRung;
  unitFleetpalId?: string;
  unitRung?: UnitRung;
  billNumber?: string;
  numberFrom?: BillNumberFrom;
  /** On a hand-off for ambiguity: every candidate, so the person chooses among them rather than searching. */
  candidates?: readonly string[];
}

export type BillMatch =
  | ({ outcome: "duplicate"; why: "same_file" | "number_at_store" } & BillMatchFound)
  | ({ outcome: "attach"; workOrderFleetpalId: string; purchaseOrderFleetpalId: string } & Required<
      Pick<BillMatchFound, "storeFleetpalId" | "storeRung" | "unitFleetpalId" | "unitRung" | "billNumber" | "numberFrom">
    >)
  | ({ outcome: "hand_off"; reason: BillHandOffReason } & BillMatchFound);

// ── normal forms ──────────────────────────────────────────────────────────────────────────────────

/** Upper case, without spaces, `#` and dashes — the RW-B0 corpus's normal form for an invoice number. */
export function normalBillNumber(raw: string): string {
  return raw.toUpperCase().replace(/[\s#-]+/g, "");
}

/** A North American number as E.164 (`+1` and ten digits), as FleetPal stores phones; anything else null. */
export function phoneE164(printed: string | null): string | null {
  if (!printed) return null;
  const digits = printed.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

const streetKey = (s: string | null) => (s ? s.toUpperCase().replace(/[.,#]/g, " ").replace(/\s+/g, " ").trim() : "");
const zip5 = (z: string | null) => /^\s*(\d{5})/.exec(z ?? "")?.[1] ?? "";
const words = (s: string | null) => (s ?? "").toLowerCase().replace(/['’]/g, "").split(/[^a-z0-9]+/).filter(Boolean);

/** The store number a bill prints: its one run of digits, leading zeros folded ("Store #0169" → "169"). */
function printedStoreNumber(printed: string | null): string | null {
  const runs = (printed ?? "").match(/\d+/g);
  return runs?.length === 1 ? runs[0]!.replace(/^0+(?=.)/, "") : null;
}

/** A chain store's number is the last word of its FleetPal name ("Love's 169", "TA Wildwood 0053"). */
function nameStoreNumber(name: string | null): string | null {
  const m = /(?:^|\s)#?(\d+)\s*$/.exec(name ?? "");
  return m ? m[1]!.replace(/^0+(?=.)/, "") : null;
}

/**
 * A printed unit number without the words shops put before it: "Truck #694", "UNIT 694", "Trl 4102" → "694",
 * "694", "4102"; leading zeros folded as the intake folds them (`foldUnitNumber`). A letter that is part of the
 * number stays ("R532309" is a trailer, "532309" a tractor).
 */
export function printedUnitNumber(printed: string | null): string {
  const bare = (printed ?? "").trim().replace(/^(?:truck|tractor|trailer|unit|trk|trl|tr)\b\.?\s*/i, "").replace(/^(?:no\.?|#)\s*/i, "");
  return foldUnitNumber(bare.replace(/\s+/g, ""));
}

// ── rung 3: the store ─────────────────────────────────────────────────────────────────────────────

type Pick1<T> = { kind: "one"; value: T } | { kind: "none" } | { kind: "many"; values: T[] };
const pick1 = <T>(values: T[]): Pick1<T> =>
  values.length === 1 ? { kind: "one", value: values[0]! } : values.length === 0 ? { kind: "none" } : { kind: "many", values };

export type StoreMatch =
  | { kind: "store"; storeFleetpalId: string; rung: StoreRung }
  | { kind: "hand_off"; reason: "no_store" | "two_stores" | "store_conflict"; candidates?: string[] };

export function matchStore(vendor: RepairBill["vendor"], stores: readonly MatchStore[]): StoreMatch {
  const rungs: [StoreRung, Pick1<string>][] = [];
  const number = printedStoreNumber(vendor?.storeNumber ?? null);
  const vendorWords = new Set(words(vendor?.name ?? null));
  if (number) {
    // The chain is the store name's first word ("love's", "boss", "petro"), which the bill must print in the
    // shop's name: store 169 of one chain is not store 169 of another.
    const hits = stores.filter((s) => nameStoreNumber(s.name) === number && vendorWords.has(words(s.name)[0] ?? "\u0000"));
    rungs.push(["store_number", pick1(hits.map((s) => s.fleetpalId))]);
  }
  const phone = phoneE164(vendor?.phone ?? null);
  if (phone) rungs.push(["phone", pick1(stores.filter((s) => s.phone === phone).map((s) => s.fleetpalId))]);
  const street = streetKey(vendor?.street ?? null);
  const zip = zip5(vendor?.zip ?? null);
  if (street && zip) {
    const hits = stores.filter((s) => streetKey(s.street) === street && zip5(s.zip) === zip);
    rungs.push(["street_zip", pick1(hits.map((s) => s.fleetpalId))]);
  }

  const ones = rungs.filter((r): r is [StoreRung, { kind: "one"; value: string }] => r[1].kind === "one");
  const distinct = [...new Set(ones.map((r) => r[1].value))];
  if (distinct.length > 1) return { kind: "hand_off", reason: "store_conflict", candidates: distinct };
  if (ones.length > 0) return { kind: "store", storeFleetpalId: ones[0]![1].value, rung: ones[0]![0] };
  const many = rungs.flatMap((r) => (r[1].kind === "many" ? r[1].values : []));
  return many.length > 0 ? { kind: "hand_off", reason: "two_stores", candidates: [...new Set(many)] } : { kind: "hand_off", reason: "no_store" };
}

// ── rung 2: the unit ──────────────────────────────────────────────────────────────────────────────

export type UnitMatch =
  | { kind: "unit"; unitFleetpalId: string; rung: UnitRung }
  | { kind: "hand_off"; reason: "no_unit" | "two_units" | "vin_not_in_fleet"; candidates?: string[] };

/**
 * A VIN decides when its check digit holds. A VIN that holds but is none of ours is a hand-off, NOT a fall back
 * to the printed unit number: a valid VIN we do not run is another carrier's truck (or our sold one), and its
 * "unit 694" is not ours. A VIN that does not hold is a misread and is set aside; the printed number decides.
 */
export function matchUnit(unit: RepairBill["unit"], units: readonly MatchUnit[]): UnitMatch {
  const vin = normaliseVin(unit?.vin ?? null);
  const vinHolds = vin.length > 0 && vinCheckDigitHolds(vin);
  if (vinHolds) {
    const byVin = pick1(units.filter((u) => normaliseVin(u.vin) === vin).map((u) => u.fleetpalId));
    if (byVin.kind === "one") return { kind: "unit", unitFleetpalId: byVin.value, rung: "vin" };
    if (byVin.kind === "many") return { kind: "hand_off", reason: "two_units", candidates: byVin.values };
    return { kind: "hand_off", reason: "vin_not_in_fleet" };
  }
  const number = printedUnitNumber(unit?.unitNumber ?? null);
  if (!number) return { kind: "hand_off", reason: "no_unit" };
  const byNumber = pick1(units.filter((u) => u.number !== null && foldUnitNumber(u.number) === number).map((u) => u.fleetpalId));
  if (byNumber.kind === "one") return { kind: "unit", unitFleetpalId: byNumber.value, rung: "unit_number" };
  if (byNumber.kind === "many") return { kind: "hand_off", reason: "two_units", candidates: byNumber.values };
  return { kind: "hand_off", reason: "no_unit" };
}

// ── the ladder ────────────────────────────────────────────────────────────────────────────────────

const printedRefs = (bill: RepairBill): string[] =>
  [bill.references?.purchaseOrderNumber, bill.references?.workOrderNumber]
    .filter((n): n is string => !!n && normalBillNumber(n).length > 0)
    .map(normalBillNumber);

const paperworkNumbers = (p: OpenPaperwork): string[] =>
  [p.workOrderNumber, p.workOrderReference, p.purchaseOrderNumber, p.purchaseOrderReference]
    .filter((n): n is string => !!n)
    .map(normalBillNumber);

export async function matchBill(bill: RepairBill, src: BillMatchSources): Promise<BillMatch> {
  if (src.alreadySettled) return { outcome: "duplicate", why: "same_file" };

  const store = matchStore(bill.vendor, src.stores);
  if (store.kind === "hand_off") return { outcome: "hand_off", reason: store.reason, candidates: store.candidates };
  const found: BillMatchFound = { storeFleetpalId: store.storeFleetpalId, storeRung: store.rung };

  const refs = printedRefs(bill);
  const ours = await src.ourNumbers(refs);
  const invoice = bill.invoiceNumber ? normalBillNumber(bill.invoiceNumber) : "";
  const shopWorkOrder = bill.references?.workOrderNumber ? normalBillNumber(bill.references.workOrderNumber) : "";
  const billNumber = invoice || (shopWorkOrder && !ours.has(shopWorkOrder) ? shopWorkOrder : "");
  if (!billNumber) return { outcome: "hand_off", reason: "no_bill_number", ...found };
  found.billNumber = billNumber;
  found.numberFrom = invoice ? "invoice" : "shop_work_order";

  if ((await src.invoiceNumbersAtStore(store.storeFleetpalId)).includes(billNumber)) {
    return { outcome: "duplicate", why: "number_at_store", ...found };
  }

  const unit = matchUnit(bill.unit, src.units);
  if (unit.kind === "hand_off") return { outcome: "hand_off", reason: unit.reason, candidates: unit.candidates, ...found };
  found.unitFleetpalId = unit.unitFleetpalId;
  found.unitRung = unit.rung;
  const settled = found as Required<Pick<BillMatchFound, "storeFleetpalId" | "storeRung" | "unitFleetpalId" | "unitRung" | "billNumber" | "numberFrom">>;

  // Rung 4. A printed number that is ours must name the paperwork we attach to; one that is not ours is the
  // shop's own and says nothing about which of our orders this is.
  const ourRefs = refs.filter((r) => ours.has(r));
  const open = await src.openPaperwork(unit.unitFleetpalId, store.storeFleetpalId);
  const named = ourRefs.length > 0 ? open.filter((p) => ourRefs.some((r) => paperworkNumbers(p).includes(r))) : [...open];
  if (ourRefs.length > 0 && named.length === 0) {
    return { outcome: "hand_off", reason: "printed_number_elsewhere", candidates: open.map((p) => p.workOrderFleetpalId), ...settled };
  }
  const chosen = pick1(named);
  if (chosen.kind === "many") {
    return { outcome: "hand_off", reason: "two_open_work_orders", candidates: chosen.values.map((p) => p.workOrderFleetpalId), ...settled };
  }
  if (chosen.kind === "one") {
    return {
      outcome: "attach",
      workOrderFleetpalId: chosen.value.workOrderFleetpalId,
      purchaseOrderFleetpalId: chosen.value.purchaseOrderFleetpalId,
      ...settled,
    };
  }
  return { outcome: "hand_off", reason: "nothing_open", ...settled };
}
