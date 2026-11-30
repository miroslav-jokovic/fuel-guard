import { z } from "zod";
import { shiftDay, type CalendarDay } from "./calendarDay.js";
import type { UserRole } from "./constants.js";

/**
 * Ordering a Med-Stop test from the product (MEDSTOP-PLAN.md §7A.4, batch UX3) — the contract and the
 * one function that builds what is sent. Every order is billed to the carrier and places a real
 * electronic collection order (there is no Med-Stop test host, Q-MS2), so the drawer shows the
 * payload BEFORE it is sent and the api rebuilds it from the same inputs with this same function:
 * the preview cannot describe one order and the confirm place another.
 *
 * Values are Med-Stop's own list codes, read live 2026-10-13 (`/List/REASONTEST`, `CATEGORYSERVICE`,
 * `CATEGORYNOTIFY`, `CATEGORYPAYMENTTEST`).
 */



/**
 * Who may ORDER a Med-Stop test (§7A.10, owner answer 1, D-MSUX1): the safety manager, an admin and
 * the recruiter, for every reason. Ordering is not reading — the recruiter still never sees a result
 * (`canReadTestingRecords` in auth.ts is unchanged). The api's route guard and the web's buttons both
 * read this list; neither types it again.
 */
export const MEDSTOP_ORDER_ROLES = ["admin", "safety_manager", "recruiter"] as const satisfies readonly UserRole[];
export const canOrderDrugTests = (role: UserRole | null | undefined): boolean =>
  role != null && (MEDSTOP_ORDER_ROLES as readonly string[]).includes(role);

export type MedstopOrderService = "drug" | "alcohol";
export const MEDSTOP_ORDER_SERVICE_CODE: Record<MedstopOrderService, "TD" | "TA"> = { drug: "TD", alcohol: "TA" };

/**
 * The reasons this drawer orders. Not every Med-Stop reason:
 * - RETURN TO DUTY and FOLLOW-UP drug tests are OBSERVED collections (§40.67(b)), so they are sent
 *   observed and their site is searched for a same-gender observer (UX5d, `medstopOrderIsObserved`).
 * - EXAMINATION / RECERTIFICATION are medical exams (TM), not drug or alcohol tests.
 * - RANDOM is offered only FROM a random selection: a random test with no selection behind it is not
 *   a random test in the §382.305 sense, and the selection is what Med-Stop links the order to.
 * - PRE-EMPLOYMENT is offered only from the hiring step (UX4, §7A.5), for a person on Med-Stop's
 *   APPLICANT roster; every other reason is for a person on its ACTIVE roster. `MEDSTOP_ORDER_ROSTER`
 *   says which, and the api looks the person up on that roster alone — a pre-employment test cannot
 *   be ordered on a working driver, nor a post-accident test on somebody not yet hired.
 */
export const MEDSTOP_ORDER_REASONS = ["PRE-EMPLOYMENT", "RANDOM", "POST-ACCIDENT", "REASONABLE SUSPICION", "RETURN TO DUTY", "FOLLOW-UP"] as const;
export type MedstopOrderReason = (typeof MEDSTOP_ORDER_REASONS)[number];
export const MEDSTOP_ORDER_REASON_LABEL: Record<MedstopOrderReason, string> = {
  "PRE-EMPLOYMENT": "Pre-employment",
  RANDOM: "Random selection",
  "POST-ACCIDENT": "Post-accident",
  "REASONABLE SUSPICION": "Reasonable suspicion",
  "RETURN TO DUTY": "Return to duty",
  "FOLLOW-UP": "Follow-up",
};

/** The Med-Stop roster a reason's person must be on — and, matched to it, which of OUR statuses. */
export type MedstopOrderRoster = "active" | "applicant";
export const MEDSTOP_ORDER_ROSTER: Record<MedstopOrderReason, MedstopOrderRoster> = {
  "PRE-EMPLOYMENT": "applicant",
  RANDOM: "active",
  "POST-ACCIDENT": "active",
  "REASONABLE SUSPICION": "active",
  "RETURN TO DUTY": "active",
  "FOLLOW-UP": "active",
};

/** The reasons Safety's header button offers: a working driver's, less RANDOM (that one comes from its selection). */
export const MEDSTOP_HEADER_ORDER_REASONS = MEDSTOP_ORDER_REASONS.filter((r) => MEDSTOP_ORDER_ROSTER[r] === "active" && r !== "RANDOM");

/**
 * Which orders are directly observed (UX5d). §40.67(b): the employer MUST direct an observed collection
 * for every return-to-duty and follow-up DRUG test. Observation is a urine-collection rule (Part 40
 * Subpart E), so an alcohol test for the same reason is a breath test and is not observed. No other
 * reason is observed from this drawer: §40.67's other cases follow a laboratory, MRO or collector finding.
 */
export const MEDSTOP_OBSERVED_REASONS = ["RETURN TO DUTY", "FOLLOW-UP"] as const satisfies readonly MedstopOrderReason[];
/** Observation the REASON forces (§40.67(b)) — no switch turns it off. */
export const medstopReasonForcesObservation = (o: Pick<MedstopOrderInput, "reason" | "service">): boolean =>
  o.service === "drug" && (MEDSTOP_OBSERVED_REASONS as readonly string[]).includes(o.reason);
/**
 * Whether the order is observed: forced by its reason, or — MSO3, owner's ruling D-MSO4 — chosen by the office
 * for a RECOLLECTION after a negative-dilute drug result (`observed: true`, allowed only with `recollectionOf`,
 * see the schema). The choice adds observation; it can never remove what §40.67(b) forces.
 */
export const medstopOrderIsObserved = (o: Pick<MedstopOrderInput, "reason" | "service"> & { observed?: boolean }): boolean =>
  medstopReasonForcesObservation(o) || (o.service === "drug" && o.observed === true);

/**
 * The donor's gender, as Med-Stop's own employee record holds it (`gender`, capitals — measured
 * 2026-10-13; `/List/GENDER` is MALE | FEMALE). Read at order time and never stored here (Q-MSUX10):
 * an observer is of the donor's gender (§40.67), so an observed order needs it and nothing else does.
 * Anything but those two values is "no gender" — the order is refused rather than guessed.
 */
export type MedstopDonorGender = "MALE" | "FEMALE";
export function medstopDonorGender(v: unknown): MedstopDonorGender | null {
  const g = typeof v === "string" ? v.trim().toUpperCase() : "";
  return g === "MALE" || g === "FEMALE" ? g : null;
}
export const MEDSTOP_NO_GENDER_REFUSAL = "Med-Stop has no gender for this driver — order it in Med-Stop.";

/**
 * Med-Stop's site search filter (`observed`, list OBSERVED: Y · F = female observer only · M = male
 * observer only · N). An observed order asks for the donor's own gender's observer by name rather than
 * Y, so the sites offered are ones that can observe THIS donor — Med-Stop's spec: "observed collections
 * only return sites able to perform a gender-matched observed collection".
 */
export function medstopSiteObserved(observed: boolean, gender: MedstopDonorGender | null): "N" | "M" | "F" {
  if (!observed) return "N";
  if (!gender) throw new Error("An observed collection's site search needs the donor's gender.");
  return gender === "MALE" ? "M" : "F";
}

/**
 * Where the office adds a person Med-Stop does not hold yet. Until UX5 creates the Med-Stop applicant
 * from ours (`/Employee/new`, D-MS1), the hiring step can only send the recruiter there. The vendor's
 * documents name no employer-portal address beyond the site itself (Q-MSUX8).
 */
export const MEDSTOP_PORTAL_URL = "https://med-stop.com";

/** How the EMPLOYER told the driver to go (Med-Stop's `notifyby`). Med-Stop itself tells nobody (D-MSUX5). */
export const MEDSTOP_NOTIFY_BY = ["DIRECT COMMUNICATION", "PHONE CALL", "SIGNED TEST NOTIFICATION FORM", "OTHER"] as const;
export type MedstopNotifyBy = (typeof MEDSTOP_NOTIFY_BY)[number];
export const MEDSTOP_NOTIFY_BY_LABEL: Record<MedstopNotifyBy, string> = {
  "DIRECT COMMUNICATION": "Told in person",
  "PHONE CALL": "Phone call",
  "SIGNED TEST NOTIFICATION FORM": "Signed notification form",
  OTHER: "Other",
};

/** A collection date this far ahead at most — Med-Stop's site search answers 30 days (spec, `d+30`). */
export const MEDSTOP_ORDER_MAX_DAYS_AHEAD = 30;

/** Our time of day, 24-hour "HH:MM" — what the drawer sends and both the order and the site search accept. */
export const medstopTimeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * Med-Stop's clock time, from ours. We hold a time of day as 24-hour "HH:MM" (the browser's time input,
 * the "Go by" default); Med-Stop's `E_VALID_TIME` — the validator on BOTH `/Request/location`'s and
 * `/Request/new`'s `requesttime` (spec: `Dto.RequestLocation`, `Dto.WizRequest`) — accepts only a
 * zero-padded 12-hour time with a space before the meridiem.
 *
 * Measured live on 2026-11-19, read-only `GET /Request/location`, after the office's first site search
 * failed: "04:00 PM", "04:15 PM", "11:30 AM", "12:00 PM", "12:00 AM", "04:00 pm" → 200; "16:00", "16:00:00",
 * "09:00", "9:00", "4:00 PM", "04:00PM", "1600", "16:00:00.000", "2026-11-20T16:00:00" → 400 "requesttime is
 * not a valid time". The spec says only `format: time`, which reads as ISO and is not what it checks. Sending
 * our own "16:00" failed the first site search ever run (no order had been placed yet), and would have
 * failed the order itself the same way.
 */
export function medstopWireTime(hhmm: string): string {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!m) throw new Error(`Not a 24-hour HH:MM time: ${hhmm}`);
  const h = Number(m[1]);
  return `${String(h % 12 || 12).padStart(2, "0")}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

/** Ours, from Med-Stop's ("04:00 PM" → "16:00"); `null` for anything `medstopWireTime` would not have written. */
export function medstopTimeOfDay(wire: string): string | null {
  const m = /^(0\d|1[0-2]):([0-5]\d) (AM|PM)$/i.exec(wire.trim());
  if (!m) return null;
  const h12 = Number(m[1]);
  if (h12 === 0) return null;
  const h = (h12 % 12) + (m[3]!.toUpperCase() === "PM" ? 12 : 0);
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

export const medstopOrderInputSchema = z
  .object({
    medstopId: z.string().trim().min(1),
    service: z.enum(["drug", "alcohol"]),
    reason: z.enum(MEDSTOP_ORDER_REASONS),
    selectionId: z.string().trim().min(1).optional(),
    locationId: z.string().trim().min(1),
    requestDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    requestTime: medstopTimeOfDaySchema,
    notifyBy: z.enum(MEDSTOP_NOTIFY_BY),
    /**
     * MSO3 (D-MSO4): the Med-Stop TEST this order recollects — a negative-dilute drug result. The api checks it
     * is that person's, a drug test, and negative-dilute; only a reader of testing records may send it.
     */
    recollectionOf: z.string().trim().min(1).optional(),
    /** MSO3: the office's choice of a directly observed recollection (§40.197(b)(1)). Off unless chosen. */
    observed: z.boolean().optional(),
  })
  .strict()
  // A random test comes from its selection — except its recollection, which comes from the dilute test it repeats.
  .refine((o) => (o.reason === "RANDOM" ? o.selectionId !== undefined || o.recollectionOf !== undefined : o.selectionId === undefined), {
    message: "A random test is ordered from its selection, and only a random test carries one.",
    path: ["selectionId"],
  })
  .refine((o) => o.recollectionOf === undefined || (o.service === "drug" && o.selectionId === undefined), {
    message: "A recollection repeats a drug test, and is not ordered from a selection.",
    path: ["recollectionOf"],
  })
  // Observation outside §40.67's cases is not the office's to choose: the switch exists only on a recollection.
  .refine((o) => o.observed !== true || o.recollectionOf !== undefined, {
    message: "A collection is observed by choice only when it recollects a negative-dilute result.",
    path: ["observed"],
  });
export type MedstopOrderInput = z.infer<typeof medstopOrderInputSchema>;

/** The office contact every order carries in place of the driver's (D-MSUX5, 0468). */
export interface MedstopOrderContact {
  email: string;
  phone: string;
}

/** Exactly what is POSTed to `/Request/new`, less the form id Med-Stop issues at send time. */
export interface MedstopOrderPayload {
  eeid: string;
  category: "TD" | "TA";
  reason: MedstopOrderReason;
  dotstatus: "Y";
  observed: "Y" | "N";
  /** Only on an observed order: why, for the collector (Med-Stop's `observedreason`, ≤ 1000). */
  observedreason?: string;
  requestdate: string;
  /** Med-Stop's 12-hour "04:00 PM" (`medstopWireTime`), not the input's "16:00". */
  requesttime: string;
  locationid: string;
  payment: "EMPLOYER";
  notifyby: MedstopNotifyBy;
  sendsms: "N";
  sendemail: "N";
  tosms: string;
  toemail: string;
}

/**
 * The order, as sent. Fixed parts and why:
 * - `dotstatus: "Y"` — every person this drawer offers is a DOT driver (170/170 on 2026-10-13), or an
 *   applicant for a DOT driving job — the only job the hiring flow hires for.
 * - `observed` — "Y" for a return-to-duty or follow-up drug test, with `observedreason` citing the rule;
 *   "N" otherwise (`medstopOrderIsObserved`). The donor's gender is NOT sent: Med-Stop's order form
 *   (`Dto.WizRequest`) has no gender key, and Med-Stop checks the site against its own record of the
 *   donor ("observed collections require a site able to perform them"). The gender is read only to
 *   choose the site search and to refuse, before billing, a donor Med-Stop holds none for.
 * - `payment: "EMPLOYER"` — "company Med-Stop credit"; every order in the last 12 months was (MS0).
 * - `sendsms`/`sendemail` "N", and `tosms`/`toemail` the OFFICE's: Med-Stop's form arrives with the
 *   driver's phone already in `tosms` (measured 2026-10-13), so it is overwritten, never left.
 */
export function buildMedstopOrderPayload(input: MedstopOrderInput, contact: MedstopOrderContact): MedstopOrderPayload {
  return {
    eeid: input.medstopId,
    category: MEDSTOP_ORDER_SERVICE_CODE[input.service],
    reason: input.reason,
    dotstatus: "Y",
    ...(medstopReasonForcesObservation(input)
      ? { observed: "Y" as const, observedreason: `${MEDSTOP_ORDER_REASON_LABEL[input.reason]} drug test: directly observed collection required by 49 CFR 40.67(b).` }
      : medstopOrderIsObserved(input)
        ? { observed: "Y" as const, observedreason: MEDSTOP_RECOLLECTION_OBSERVED_REASON }
        : { observed: "N" as const }),
    requestdate: input.requestDate,
    requesttime: medstopWireTime(input.requestTime),
    locationid: input.locationId,
    payment: "EMPLOYER",
    notifyby: input.notifyBy,
    sendsms: "N",
    sendemail: "N",
    tosms: contact.phone,
    toemail: contact.email,
  };
}

/** Why a recollection is observed, for the collector (D-MSO4: the office's choice, citing the rule it follows). */
export const MEDSTOP_RECOLLECTION_OBSERVED_REASON =
  "Recollection after a negative-dilute result: immediate recollection under direct observation, 49 CFR 40.197(b)(1).";

/** Med-Stop's request statuses that are not finished — a second order beside one of these is refused. */
const OPEN_REQUEST_STATUSES: ReadonlySet<string> = new Set(["PROCESSING", "OPEN", "ACTIVE", "PREPARE", "TESTING"]);
export const medstopRequestIsOpen = (status: string | null | undefined): boolean =>
  OPEN_REQUEST_STATUSES.has((status ?? "").toUpperCase());

/** Med-Stop names a request's test either by code (TD) or by label (DRUG TEST); both mean the same. */
export function medstopRequestService(row: { service?: string | null; category?: string | null }): MedstopOrderService | null {
  const v = `${row.service ?? ""} ${row.category ?? ""}`.toUpperCase();
  if (/\bTD\b|DRUG/.test(v)) return "drug";
  if (/\bTA\b|ALCOHOL/.test(v)) return "alcohol";
  return null;
}

/** Why an order cannot be placed, in the office's words; empty = it may go. Checked again by the api. */
export function medstopOrderRefusal(input: MedstopOrderInput, today: CalendarDay): string | null {
  if (input.requestDate < today) return "Pick today or a later day for the collection.";
  if (input.requestDate > shiftDay(today, MEDSTOP_ORDER_MAX_DAYS_AHEAD))
    return `Pick a collection day within ${MEDSTOP_ORDER_MAX_DAYS_AHEAD} days.`;
  return null;
}

/** One collection site, as `/Request/location` ranks them (Med-Stop sites first, then distance and rating). */
export interface MedstopSite {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  // No distance: Med-Stop sends none. Its row is `id, text, pref, name, address, city, state, zip, rating,
  // requests`, and `text` — once read here as "distance text" — is the whole address again (measured
  // 2026-11-19, ZIP 60601, 73301 and a lat/lng search). The order of the list is Med-Stop's distance ranking.
  /** Requests already booked in the chosen slot. */
  booked: number | null;
  /**
   * Med-Stop's `pref` = "Y" — a site Med-Stop ranks first (its own, per the spec's "Med-Stop sites first").
   * Shown as a fact in the site's details, never used to re-order: the list keeps Med-Stop's ranking.
   */
  preferred: boolean;
  /** Med-Stop's `rating` (a string such as "5" on the wire); null when absent or not a number. */
  rating: number | null;
  // Phone, hours and miles are NOT Med-Stop's: its search sends none of them (live 5.0.1, 2026-11-30). They are
  // HERE's listing of the place at the site's address, matched strictly (`apps/api/.../medstop/siteDetails.ts`,
  // a labelled workaround for MEDSTOP-PLAN.md Q-MSO5). Each is empty when the match is not certain.
  /** The site's phone from its HERE listing, E.164 ("+17732831881"); null when not certainly the same place. */
  phone?: string | null;
  /** Opening hours as HERE writes them ("Mon-Fri: 09:00 - 18:00"); empty when unknown. */
  hours?: string[];
  /** Straight-line miles from the search's centre (the ZIP, or the truck); null when the address was not found. */
  miles?: number | null;
}

/** A person the drawer may order for: on the reason's Med-Stop roster, matched by licence or name+DOB (R3). */
export interface MedstopOrderablePerson {
  medstopId: string;
  driverId: string;
  name: string;
}

export interface MedstopOrderPreview {
  payload: MedstopOrderPayload;
  person: MedstopOrderablePerson;
}

/**
 * What happened to the hiring step's appointment after a pre-employment order (MSO1, D-MSO1):
 * - `filled` — the appointment now holds the site Med-Stop booked, its address, the "go by" and the code;
 * - `site_unread` — the order is placed, but Med-Stop's request could not be read back, so nothing was
 *   written: the office types the appointment as before;
 * - `not_filled` — read, but the step refused it (no live invitation, say).
 * `null` for every other reason: only an applicant has a step to fill.
 */
export type MedstopOrderAppointment = "filled" | "site_unread" | "not_filled";

export interface MedstopOrderPlaced {
  /** Med-Stop's new request; null when its answer did not name one — placed all the same (see `placedRequestIdOf`). */
  requestId: string | null;
  appointment: MedstopOrderAppointment | null;
}

/**
 * Where and by when the applicant goes, as Med-Stop's own request reads after the order (`GET
 * /Request/{id}`, MSO1). `goBy` is the carrier's wall clock (`YYYY-MM-DDTHH:MM`) — the deadline the order
 * was placed with. `reference` is the request's code (and registration number) the site asks for.
 * Med-Stop's half reads it; recruiting's half writes the step's appointment from it.
 */
export interface MedstopOrderedCollection {
  requestId: string;
  siteName: string;
  siteAddress: string;
  sitePhone: string | null;
  goBy: string;
  reference: string | null;
}

/**
 * The order's default "Go by" (D-MSO2): the NEXT business day at 4:00 pm in the carrier's zone. Measured
 * over 90 days of the office's own orders (§7A.21): the requested time clusters at 16:00 and people are
 * collected a median 2.2 h before it — the time is a deadline, not an appointment. Business day = Monday
 * to Friday; holidays are not modelled anywhere in the product, so the office moves the day by hand on one.
 */
export const MEDSTOP_GO_BY_TIME = "16:00";
export function medstopDefaultGoBy(today: CalendarDay): { requestDate: CalendarDay; requestTime: string } {
  let day = shiftDay(today, 1);
  // A CalendarDay at noon UTC is that same weekday everywhere.
  while ([0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())) day = shiftDay(day, 1);
  return { requestDate: day, requestTime: MEDSTOP_GO_BY_TIME };
}

/**
 * Closing an open order from the hiring step (MEDSTOP-PLAN §7A.21, MSO2, owner's ruling D-MSO3): "Didn't go —
 * mark no-show" and "Cancel order", through `POST /Request/{id}/status` — Med-Stop's one door for a request's
 * final outcome. The codes are Med-Stop's list STATUSREQUESTCLOSE, read live 2026-11-03: REFUSAL ("REFUSAL TO
 * TEST"), NO SHOW, CANCELED ("REQUEST CANCELED").
 *
 * ⚠ REFUSAL is deliberately not offered. A refusal to test is a §40.191 determination with consequences
 * (Med-Stop's own form then demands the notification and opens the follow-up); it is the DER's, made with
 * the facts, never a button on a recruiter's step. Not going by the deadline is a NO SHOW, not a refusal.
 */
export const MEDSTOP_CLOSE_STATUSES = ["NO SHOW", "CANCELED"] as const;
export type MedstopCloseStatus = (typeof MEDSTOP_CLOSE_STATUSES)[number];
export const MEDSTOP_CLOSE_LABEL: Record<MedstopCloseStatus, string> = {
  "NO SHOW": "Didn't go — mark no-show",
  CANCELED: "Cancel order",
};

/**
 * The comment Med-Stop records on the request (`comment`, required, at least 30 characters). Fixed words, so
 * the preview shows exactly what goes; the office's own reason, when it gives one, follows them.
 */
export const MEDSTOP_CLOSE_COMMENT: Record<MedstopCloseStatus, string> = {
  "NO SHOW": "No show: the donor did not go to the collection site by the deadline. Closed by the employer's office.",
  CANCELED: "Request canceled by the employer's office: this collection is no longer needed as ordered.",
};
export const MEDSTOP_CLOSE_NOTE_MAX_LENGTH = 500;

export const medstopCloseInputSchema = z
  .object({
    status: z.enum(MEDSTOP_CLOSE_STATUSES),
    note: z.string().trim().max(MEDSTOP_CLOSE_NOTE_MAX_LENGTH).optional(),
  })
  .strict();
export type MedstopCloseInput = z.infer<typeof medstopCloseInputSchema>;

export function medstopCloseComment(input: MedstopCloseInput): string {
  return input.note ? `${MEDSTOP_CLOSE_COMMENT[input.status]} ${input.note}` : MEDSTOP_CLOSE_COMMENT[input.status];
}

/** What closing will do, as the drawer shows it before the office confirms — built by the api from Med-Stop's own reads. */
export interface MedstopClosePreview {
  requestId: string;
  status: MedstopCloseStatus;
  /** Exactly the `comment` that will be sent. */
  comment: string;
  person: string;
  site: string | null;
  goBy: string | null;
}

/** After a close: the order to place again, filled from the closed one (D-MSO3's "Order again"). */
export interface MedstopClosed {
  requestId: string;
  status: MedstopCloseStatus;
  reorder: { medstopId: string; zip: string | null; locationId: string | null } | null;
}
