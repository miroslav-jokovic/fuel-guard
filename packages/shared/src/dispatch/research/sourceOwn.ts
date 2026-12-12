/**
 * RES-8 `source_own` — our own open loads with no truck, as load postings (DISPATCH-WORKERS-PLAN §5.2 RES-8,
 * D-DSW66). The answer half: pure, over what `listUncoveredLoads` (loads module, E49) returns, with the read's
 * time passed in (D-DSW16).
 *
 * Our own freight is the first source because it needs no licence, no credential and no outside answer
 * (D-DSW66): it runs through the same rules as any posting, so it is one more RES-8 under the same contract
 * (`externalLoadContract.ts`), and nothing downstream asks which source a posting came from to decide how to
 * read it.
 *
 * ── WHAT IS CARRIED, AND WHAT IS NOT ─────────────────────────────────────────────────────────────
 * Stops in order with McLeod's own coordinates and appointments (E46), the customer, the broker's number,
 * commodity, weight, pieces and the hazmat flag — the fields M27 measured on these loads. Not carried: the
 * price (D-RATE7; RES-12 reads it behind `dispatch.load_rates`), and the mirror's `equipment`, which is the
 * ASSIGNED trailer's type and not the one the load needs (E49, U65) — so `equipmentRequired` is null.
 *
 * ── UNKNOWN WHEN THE SOURCE FAILED (§5.2) ────────────────────────────────────────────────────────
 * The read threw. Nothing else: an empty list is an answer ("no open load without a truck"), and a list cut at
 * `UNCOVERED_CAP` is an answer that says so (`truncated`), never a silently shorter one.
 */
import type { LoadStatus } from "../../loadsContract.js";
import type { LoadPosting } from "../externalLoadContract.js";
import { unitMeta, unknownAnswer, UNKNOWN_WHY_MAX, type UnitAnswer } from "../unit.js";

export const SOURCE_OWN_UNIT = unitMeta("source_own", 1);

/** One stop of an open load, as the loads module lists it. */
export interface OwnOpenStop {
  seq: number;
  kind: "pickup" | "dropoff";
  name: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  appointmentStart: string | null;
  appointmentEnd: string | null;
  lat: number | null;
  lon: number | null;
}

/**
 * One open load with no truck, as the loads module lists it (`listUncoveredLoads`). Defined here, in the shared
 * package, so the module's list and this unit read one shape.
 */
export interface OwnOpenLoad {
  id: string;
  ref: string;
  status: LoadStatus;
  externalStatus: string | null;
  customerCode: string | null;
  customerName: string | null;
  brokerRef: string | null;
  commodity: string | null;
  weightLbs: number | null;
  pieces: number | null;
  hazmat: boolean;
  /** ⚠ The ASSIGNED trailer's type, not the one the load needs (E49): never read as a requirement. */
  equipment: string | null;
  createdAt: string;
  stops: OwnOpenStop[];
}

/** What the read gave: the list, or the error it threw. */
export type OwnOpenLoadsRead = { ok: true; loads: readonly OwnOpenLoad[]; truncated: boolean } | { ok: false; error: string };

export interface SourceOwnAnswer {
  postings: LoadPosting[];
  /** The list reached the loads module's cap, so open loads beyond it were not read. */
  truncated: boolean;
}

export function ownPosting(l: OwnOpenLoad, readAt: string): LoadPosting {
  return {
    source: "own",
    sourcePostingId: l.id,
    ref: l.ref,
    readAt,
    customer: l.customerCode == null && l.customerName == null ? null : { code: l.customerCode, name: l.customerName },
    brokerRef: l.brokerRef,
    commodity: l.commodity,
    weightLbs: l.weightLbs,
    pieces: l.pieces,
    hazmat: l.hazmat,
    equipmentRequired: null,
    stops: [...l.stops]
      .sort((a, b) => a.seq - b.seq)
      .map((s) => ({
        seq: s.seq, kind: s.kind, name: s.name, city: s.city, state: s.state, postalCode: s.postalCode,
        appointmentStart: s.appointmentStart, appointmentEnd: s.appointmentEnd, lat: s.lat, lng: s.lon,
      })),
  };
}

const FAILED = "our own open loads could not be read: ";

export function sourceOwn(read: OwnOpenLoadsRead, readAt: string): UnitAnswer<SourceOwnAnswer> {
  if (!read.ok) {
    // The database's message is kept to the room the flow record has for a reason (UNKNOWN_WHY_MAX).
    return unknownAnswer(FAILED + (read.error.trim() || "no message").slice(0, UNKNOWN_WHY_MAX - FAILED.length));
  }
  return { postings: read.loads.map((l) => ownPosting(l, readAt)), truncated: read.truncated };
}
