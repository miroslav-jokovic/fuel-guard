import { z } from "zod";

/**
 * A load posting, as every load source hands it to flow A (DISPATCH-WORKERS-PLAN §5.2 RES-8, LOG-2, D-DSW80,
 * D-DSW112) — one contract for our own open loads and for every outside board that is connected later.
 *
 * ── A POSTING IS ONE READ OF ONE SOURCE; AN `ExternalLoad` IS ONE REAL LOAD ──────────────────────
 * RES-8 (`source_<name>`, one unit per source) returns postings, each with the time it was read. LOG-2
 * (`normalise_dedupe`) makes one `ExternalLoad` per real load out of them, naming every place it was posted
 * (D-DSW112), and never merges two postings whose broker number or contact differ (D-DSW48). The merge rule is
 * LOG-2's; this file only fixes the shapes both sides read.
 *
 * ── WHAT IS NOT HERE, ON PURPOSE ─────────────────────────────────────────────────────────────────
 * - **The rate.** Our own loads' price is read only behind `dispatch.load_rates` (D-RATE7), and RES-12 reads it
 *   when it is built. An outside posting's rate, and how a posted rate is held against a signed one (U56,
 *   D-DSW69), arrive with the first outside source. A field added before either would be filled by a guess.
 * - **The trailer the load needs, for our own loads.** The mirror's `loads.equipment` is the type of the trailer
 *   already assigned, not the one the load needs (E49, U65). `equipmentRequired` is null when the source does
 *   not state it, and `source_own` never fills it from the assigned trailer.
 * - **Free text and its requirement terms.** RES-9 reads an outside posting's text (D-DSW36); our own loads
 *   have none to read (§5.7).
 */

/**
 * A posting's key is the one `dispatch_postings` stores (DSW-F1, D-DSW75): its source, the source's own id for it,
 * and when it was read. The two limits below are that table's checks, so a posting the contract accepts is a row
 * the flow record accepts, and the test pins them against each other.
 */
export const LOAD_SOURCE_KEY_PATTERN = /^[a-z][a-z0-9_]{1,40}$/;
export const SOURCE_POSTING_ID_MAX = 200;

/** The sources connected so far. One word per source, added with its RES-8 unit (§5.11, D-DSW80). */
export const LOAD_SOURCES = ["own"] as const;
export type LoadSource = (typeof LOAD_SOURCES)[number];

const iso = z.string();

export const postingStopSchema = z.object({
  /** The stop's order within the load, as the source numbers it. */
  seq: z.number().int(),
  kind: z.enum(["pickup", "dropoff"]),
  name: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  postalCode: z.string().nullable(),
  appointmentStart: iso.nullable(),
  appointmentEnd: iso.nullable(),
  /** The source's own coordinates (McLeod's for our loads, E46); null when it gave none. Never geocoded here (D-DSW99). */
  lat: z.number().nullable(),
  lng: z.number().nullable(),
});
export type PostingStop = z.infer<typeof postingStopSchema>;

export const loadPostingSchema = z.object({
  /** The source's adapter key (D-DSW80): one of `LOAD_SOURCES`, each in the flow record's key shape (tested). */
  source: z.enum(LOAD_SOURCES),
  /** The source's own id for the posting: our `loads.id` for `own`. */
  sourcePostingId: z.string().min(1).max(SOURCE_POSTING_ID_MAX),
  /** The reference a person reads (McLeod's order number for `own`). */
  ref: z.string().nullable(),
  /** When this read was made — a posting is a fact at a time (§5.2 RES-8). */
  readAt: iso,
  customer: z.object({ code: z.string().nullable(), name: z.string().nullable() }).nullable(),
  brokerRef: z.string().nullable(),
  commodity: z.string().nullable(),
  weightLbs: z.number().nullable(),
  pieces: z.number().nullable(),
  /** The source's own hazmat flag; null when it states none. */
  hazmat: z.boolean().nullable(),
  /** The trailer type the source says the load needs; null when it does not say (always, for `own` — E49). */
  equipmentRequired: z.string().nullable(),
  stops: z.array(postingStopSchema),
});
export type LoadPosting = z.infer<typeof loadPostingSchema>;

/** One real load, as LOG-2 makes it from one posting or several (D-DSW112). */
export const externalLoadSchema = z.object({
  postings: z.array(loadPostingSchema).min(1),
});
export type ExternalLoad = z.infer<typeof externalLoadSchema>;
