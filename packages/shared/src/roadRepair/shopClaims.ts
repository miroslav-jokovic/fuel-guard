import { z } from "zod";
import { isRepairChip, REPAIR_CHIPS } from "./chips.js";

/**
 * What a person learned about a repair shop, recorded (REPAIR-SEARCH-PLAN §7.4, RS7; MAIN's audit ruling Q3,
 * 2026-12-09: the claim writer as a door and a route, no screen yet). One request is one call or one staff note about
 * ONE shop, and it may say several things ("open, can do brakes, takes hazmat"). Each becomes one append-only
 * `repair_shop_claims` row through 0673's `record_repair_shop_claims`, and the search reads the newest live one per
 * (claim, chip) (`liveClaims`, rankModel.ts). A correction is a newer claim, never an edit.
 *
 * ── THE LIST IS 0673's ───────────────────────────────────────────────────────────────────────────────────
 * `SHOP_CLAIMS` is the `repair_shop_claims.claim` CHECK, and `PERSON_CLAIM_SOURCES` its `source` CHECK minus
 * `repair_feedback` (a system's, which records no person). `supabase/tests/repair-shops.test.mjs` holds both equal to
 * the database, so a drift fails there.
 *
 * ── WHAT THE WRITER SETS, NOT THE CALLER ─────────────────────────────────────────────────────────────────
 * The person is the session's (0673: "the person is the parameter, like the tenant"). `available_now` expires
 * `AVAILABLE_NOW_HOURS` after it was observed (§6.4's two-hour window; 0673 refuses an open-ended one). The other
 * claims do not expire: a shop that closed or stopped taking hazmat is corrected by the next call, and every reason
 * the search shows carries the claim's age (D-IRS7).
 */

export const SHOP_CLAIMS = [
  "exists", "closed", "phone_works", "can_do", "available_now", "mobile", "tow_heavy",
  "open_24h", "hazmat_ok", "reefer_ok", "pays_efs_check",
] as const;
export type ShopClaim = (typeof SHOP_CLAIMS)[number];

export const PERSON_CLAIM_SOURCES = ["call", "staff"] as const;

export const AVAILABLE_NOW_HOURS = 2;
/** A claim observed further ahead than this is a wrong clock, not a call. */
const FUTURE_SLACK_MS = 5 * 60_000;

const claimItem = z
  .object({
    claim: z.enum(SHOP_CLAIMS),
    /** The problem chip a `can_do` is about; required for it, refused for every other claim (0673's CHECK). */
    chip: z.enum(REPAIR_CHIPS).optional(),
    value: z.boolean(),
  })
  .strict()
  .refine((c) => (c.claim === "can_do") === (c.chip !== undefined), {
    message: "can_do needs a chip, and only can_do takes one",
    path: ["chip"],
  });

export const shopClaimsRequestSchema = z
  .object({
    claims: z.array(claimItem).min(1).max(SHOP_CLAIMS.length + REPAIR_CHIPS.length),
    source: z.enum(PERSON_CLAIM_SOURCES),
    /** What was said, in the recorder's words or the shop's — never text copied from a listing (D-IRS4). */
    note: z.string().trim().min(1).max(500).optional(),
    /** When it was said; the server's clock when absent. */
    observedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict()
  .refine((r) => new Set(r.claims.map((c) => `${c.claim}:${c.chip ?? ""}`)).size === r.claims.length, {
    message: "a claim appears twice",
    path: ["claims"],
  });
export type ShopClaimsRequest = z.infer<typeof shopClaimsRequestSchema>;

/** One row for `record_repair_shop_claims` (0673), the person and tenant excluded: the door takes them as parameters. */
export interface ShopClaimRow {
  shop_id: string;
  claim: ShopClaim;
  chip: string | null;
  value: boolean;
  source: (typeof PERSON_CLAIM_SOURCES)[number];
  note: string | null;
  observed_at: string;
  expires_at: string | null;
}

export type ShopClaimsRowsResult = { ok: true; rows: ShopClaimRow[] } | { ok: false; reason: "observed_in_future" };

/** The rows one request writes; the note rides on each, so every row reads whole on its own. */
export function shopClaimRows(shopId: string, req: ShopClaimsRequest, now: Date): ShopClaimsRowsResult {
  const observed = req.observedAt ? new Date(req.observedAt) : now;
  if (observed.getTime() > now.getTime() + FUTURE_SLACK_MS) return { ok: false, reason: "observed_in_future" };
  const observedAt = observed.toISOString();
  const expires = new Date(observed.getTime() + AVAILABLE_NOW_HOURS * 3_600_000).toISOString();
  return {
    ok: true,
    rows: req.claims.map((c) => ({
      shop_id: shopId,
      claim: c.claim,
      chip: c.claim === "can_do" && c.chip && isRepairChip(c.chip) ? c.chip : null,
      value: c.value,
      source: req.source,
      note: req.note ?? null,
      observed_at: observedAt,
      expires_at: c.claim === "available_now" ? expires : null,
    })),
  };
}
