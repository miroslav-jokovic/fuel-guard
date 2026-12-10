/**
 * FleetPal — the maintenance collector's wire contracts (FLEETPAL-INTEGRATION-PLAN.md step F1).
 *
 * The vendor's API is documented at `openapi.fleetpal.io/v1`; the document itself lives in
 * `docs/FleetPal/` and is **gitignored** — it is not ours to redistribute, and 830 KB of generated
 * JSON would land in a diff nobody could review. `docs/FleetPal/SOURCE.md` records which version
 * these schemas were built from, and that matters: `info.version: v1` is held constant by the
 * vendor across additive changes and identifies no snapshot.
 *
 * ── WHY THIS IS SPLIT ACROSS FOUR FILES ──────────────────────────────────────────────────────
 * Not the 500-line budget alone — the seam is the vendor's own. `primitives` holds the four wire
 * conventions everything depends on; `equipment` is the unit and what is wrong with it;
 * `repair` is the work order and what it cost; `purchasing` is the catalogue and the paperwork.
 * A reader looking for "why is the odometer 663 million" finds it in one place.
 *
 * ── WHAT A CONTRACT HERE PROMISES, AND WHAT IT DOES NOT ──────────────────────────────────────
 * It promises the shape we depend on is present and typed. It does **not** promise the vendor sends
 * nothing else: every object is `z.looseObject`, every vocabulary is `z.string()` with a separate
 * `const` of known members, and both choices exist because the vendor reserves the right to add
 * response fields and enum members inside v1 while instructing consumers to ignore what they do not
 * recognise. A strict contract would turn an allowed change into an outage.
 *
 * The gap that leaves — a parser that accepts a value nothing has been written to handle — is
 * closed by `lint:fleetpal-contract`, which compares these schemas against
 * `fleetpal/fieldManifest.generated.json`, a field-name-only artefact derived from the spec.
 * That indirection is not ceremony: the spec is absent in CI by design, so a gate reading it
 * directly would SKIP on every CI run while appearing to pass — the failure mode `lint:wsdl` spent
 * ten days in.
 *
 * ── ⚠ NO VENDOR PROSE, AND NO VMRS TEXT, IS STORED ANYWHERE IN THIS TREE ─────────────────────
 * VMRS component, complaint, reason-for-repair and manufacturer arrive as ids that resolve to a
 * code and an English description. The code is a fact about a repair we performed and is ours to
 * keep; the description is licensed TMC material whose distribution tier is a recurring fee we
 * chose not to pay (D-FP8, ruled by the owner 2026-09-10). Descriptions are fetched at display
 * time and dropped. Nothing here has a description column, and no schema in this directory carries
 * one.
 */

export * from "./fleetpal/primitives.js";
export * from "./fleetpal/equipment.js";
export * from "./fleetpal/repair.js";
export * from "./fleetpal/purchasing.js";
export * from "./fleetpal/coverage.js";

// ── OUR OWN API, WHICH IS NOT THE VENDOR'S WIRE ─────────────────────────────────────────────────
//
// Everything re-exported above models what FleetPal sends us. What follows models what OUR client
// sends US — the reconciliation screen's verbs (F5). They live in this file rather than in
// `fleetpal/`, because `lint:fleetpal-contract` holds that directory against a manifest generated
// from the vendor's spec, and a schema of ours in there would be a field the vendor never declared.

import { z } from "zod";
import { recordId } from "./recordId.js";

/**
 * Link one FleetPal unit to one of our vehicles or trailers by hand, or break the link.
 *
 * The manual link exists because §2.6 refuses to guess: VIN decides, unit number is the fallback,
 * and what is left over stays visible so a person can finish it. Measured 2026-09-21, that is 48
 * units of 474 — mostly sold or superseded equipment, which is exactly the population a matcher
 * should not be inventing joins for.
 *
 * ⚠ **`unlink` is not "delete the row"** — it returns the unit to `unmatched`, where it is still
 * counted and still shown. A FleetPal unit we have chosen not to map is a fact about the
 * reconciliation, and D-FP14 requires that the count of unmatched units travels beside every
 * per-unit cost figure the product prints.
 */
export const fleetpalUnitLinkSchema = z.union([
  z.object({
    kind: z.enum(["tractor", "trailer"]),
    equipmentId: recordId(),
  }),
  z.object({ unlink: z.literal(true) }),
]);
export type FleetpalUnitLink = z.infer<typeof fleetpalUnitLinkSchema>;

/**
 * The key, as the admin pastes it into Settings → FleetPal.
 *
 * Bounds only, no shape: the vendor documents a bearer token and nothing about its format, and a
 * pattern guessed from one key would refuse the next one FleetPal issues. The real check is the
 * probe the route makes before it stores anything.
 */
export const fleetpalApiKeySchema = z.object({ apiKey: z.string().trim().min(16).max(512) });
export type FleetpalApiKeyInput = z.infer<typeof fleetpalApiKeySchema>;

/**
 * `GET /api/integrations/fleetpal/config` — never key material, not even a masked prefix.
 *
 * ⚠ **Three switches, and the page must name the one that is off.** `hasKey` and `enabled` are this
 * org's; `schedulerOn` is the deploy's `FLEETPAL_SYNC_ENABLED`. Until 2026-10-04 the plan said "store
 * the key through `setApiKey`" and nothing called it, so the collector sat idle for thirteen days
 * with every one of these false and no screen that said so.
 */
export interface FleetpalConnectionStatus {
  hasKey: boolean;
  enabled: boolean;
  schedulerOn: boolean;
  syncHours: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  /** One row per collection that has ever run; an empty list means no sweep has happened yet. */
  resources: {
    resource: string;
    lastRunAt: string | null;
    lastError: string | null;
    rowsSeen: number;
  }[];
  /**
   * F15: instant updates — FleetPal calls us when a work order opens, pends, closes or completes, a
   * PM falls due, or a defect is resolved, and the sweep runs then instead of at the next hour.
   * Optional so an older API's answer still parses.
   */
  instantUpdates?: FleetpalInstantUpdates;
}

/**
 * The events F15 subscribes to (FLEETPAL-INTEGRATION-PLAN.md §2.8). Each is a WAKE-UP (D-FP10): the
 * sweep re-reads through the API and nothing in a payload is written.
 *
 * ⚠ Deliberately NOT here: `fault_code.*`, `fault_rule.applied`, `invitation.*`, `member.*` — they fire
 * about data no endpoint serves, so a delivery would name a resource we cannot fetch back. And none
 * of the purchasing events: the sweep reads purchase orders hourly and no screen needs them sooner.
 */
export const FLEETPAL_WEBHOOK_EVENTS = [
  "work_order.opened",
  "work_order.pended",
  "work_order.closed",
  "work_order.completed",
  "work_order.canceled",
  "pm_schedule.due_soon",
  "defect.resolved",
  "unit.status_changed",
] as const;
export type FleetpalWebhookEvent = (typeof FLEETPAL_WEBHOOK_EVENTS)[number];

export interface FleetpalInstantUpdates {
  /** Every event above has an active subscription. */
  on: boolean;
  events: string[];
  /** `PUBLIC_API_URL` is set — without it FleetPal has nowhere to call. */
  publicUrlConfigured: boolean;
  lastDeliveryAt: string | null;
}

export const fleetpalInstantUpdatesInputSchema = z.object({ on: z.boolean() });

/** `POST /v1/webhook-subscriptions` — the only response that ever carries the `secret`. */
export const fleetpalWebhookSubscriptionCreatedSchema = z.looseObject({
  id: z.string().min(1),
  event_key: z.string(),
  target_url: z.string(),
  is_active: z.boolean(),
  secret: z.string().min(1),
});

export * from "./fleetpal/units.js";

/**
 * `GET /api/maintenance/fleetpal/components?q=` — the component picker on a 360 repair work order's job line
 * (BOARD YELLOW orders-v 2, lane W's W#7 picker). Read live from FleetPal's `/v1/vmrs-components` on every search and
 * NEVER stored (D-FP8: the words are licensed TMC material). `id` is what a job line keeps (`componentFleetpalId`,
 * D-RW10); `code` and `description` are shown, and only `code` may ever be written down.
 */
export const fleetpalComponentSearchQuerySchema = z.object({ q: z.string().trim().min(2).max(80) });
export interface FleetpalComponentChoice {
  id: string;
  code: string;
  description: string;
  /** 0 group · 1 system · 2 assembly · 3 component. */
  level: number;
}
/** `connected: false` = the org has no switched-on FleetPal key, so there is nothing to search (not an error). */
export interface FleetpalComponentSearchResponse {
  connected: boolean;
  components: FleetpalComponentChoice[];
}
