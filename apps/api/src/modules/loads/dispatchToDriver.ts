import type { SupabaseClient } from "@supabase/supabase-js";
import {
  composeLoadDispatchSms,
  dispatchReachable,
  dispatchSeatNote,
  dispatchSeats,
  driverHasAppLogin,
  isDispatchable,
  RETURN_TO_DUTY_BLOCK,
  type DispatchSmsStop,
  type LoadDispatch,
  type LoadDispatchSummary,
  type LoadDispatchPreview,
  type LoadDispatchSmsReason,
} from "@silvicom/shared";
import type { Env } from "../../env.js";
import { smsConfigured } from "../../lib/sms.js";
import { organizationTimezone } from "../idle/index.js";
import { returnToDutyBlocked } from "../recruiting/index.js";
import { mapChunks } from "../../lib/paging.js";
import { loginForDriver, notify } from "../messaging/index.js";
import { readDispatchFacts } from "./dispatchFacts.js";
import type { DispatchResult } from "./dispatchLoads/shared.js";

/**
 * Dispatch — the office sends a McLeod load to a driver (LOADS-MIRROR-PLAN.md LR-D2; D-LMR5, D-LMR6).
 *
 * It does not write the load. `loads` is McLeod's and every sync overwrites it (D-LMR2), so the act is
 * an append-only `load_dispatches` row (0370): who sent which load to whom, when, the exact text, and
 * what became of it. Re-sending, or sending to somebody other than McLeod's driver, is a new row.
 *
 * ── THE TEXT IS NEVER SENT HERE YET, AND THAT IS THE RULING, NOT AN OMISSION ──────────────────────
 * `lib/sms.ts` sends bytes to a number and asks no questions; every decision about WHETHER lives with
 * its caller (`applicationSms.ts`). Consent is the one that cannot be skipped, and the only consent
 * instrument this product has, `SMS_CONSENT`, is limited in its own words to "messages about your own
 * application". A load sheet is not that, so texting one on it would be sending without consent the
 * day Telnyx gets a number. Until Q-LMR9 is ruled (dispatch consent wording, and the 10DLC campaign
 * use-case that covers it) the answer is recorded, never assumed:
 *
 *   · SMS not configured (today)      → `not_sent` / `sms_not_configured`
 *   · SMS configured, no dispatch consent → `not_sent` / `no_dispatch_consent`
 *
 * The row is still written in both cases: the dispatcher's decision is the fact D-LMR5 asks for, and it
 * is what the driver app reads ("loads sent to me"). How the text goes is a separate outcome.
 *
 * ── THE APP CHANNEL (DRIVER-APP-ENTERPRISE-PLAN S1.1, 2026-11-27) ───────────────────────────────────
 * D-LMR6 named the channels "`sms` now, `app` later". Later is now: when the driver has an active app
 * login, Send puts the load in their app — 0655 shows a sent load at every McLeod status — so the one
 * row a Send writes is `app` / `sent`, and a `load_offered` notification ("New load from dispatch") goes
 * to the driver and, when the dispatch names McLeod's driver, to the McLeod co-driver (O-3). Without a
 * login nothing reaches a phone, and the row stays the held `sms` record above. ONE row per Send either
 * way: the office's history reads one line per decision, and the visibility rule reads the latest row
 * whatever its channel (0371/0655). A muted or undelivered push does not change `sent`: the load is in
 * the app regardless, and push health is its own signal (`pushHealth.ts`).
 */

type Unit = { unit_number: string } | { unit_number: string }[] | null;
const unit = (u: Unit): string | null => (Array.isArray(u) ? (u[0]?.unit_number ?? null) : (u?.unit_number ?? null));

/** A preview IS the prepared dispatch: what the modal shows is exactly what Send stores. */
type Prepared = LoadDispatchPreview;

/** Why a text will not go out — see the header. Never null today: no path sends yet. */
function smsHold(env: Env): LoadDispatchSmsReason {
  return smsConfigured(env) ? "no_dispatch_consent" : "sms_not_configured";
}

/** Everything a dispatch needs, read org-scoped, or the reason it cannot be made. */
async function prepare(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  loadId: string,
  driverId: string,
): Promise<DispatchResult<Prepared>> {
  const [loadRes, driverRes, stopsRes, orgRes] = await Promise.all([
    admin
      .from("loads")
      .select("id, ref, status, source, external_closed_at, driver_id, co_driver_id, vehicles(unit_number), trailers(unit_number)")
      .eq("org_id", orgId)
      .eq("id", loadId)
      .maybeSingle(),
    admin
      .from("drivers")
      .select("id, full_name, status, user_id, app_access_enabled")
      .eq("org_id", orgId)
      .eq("id", driverId)
      .maybeSingle(),
    admin
      .from("load_stops")
      .select("seq, kind, name, location_name, city, state, appointment_start")
      .eq("org_id", orgId)
      // D-MK15 (T1 N-7): the SMS lists the stops McLeod lists now, never one it removed.
      .is("mcleod_removed_at", null)
      .eq("load_id", loadId)
      .order("seq", { ascending: true }),
    admin.from("organizations").select("name, operating_hours").eq("id", orgId).maybeSingle(),
  ]);

  const load = loadRes.data as
    | {
        id: string;
        ref: string;
        status: string;
        source: string;
        external_closed_at: string | null;
        driver_id: string | null;
        co_driver_id: string | null;
        vehicles: Unit;
        trailers: Unit;
      }
    | null;
  if (!load) return { ok: false, status: 404, code: "not_found", message: "That load no longer exists" };
  // Dispatch is the McLeod path (D-LMR5). Manual loads can no longer be made (LR6, Q-LMR7), and one
  // that already exists has no dispatch to give it.
  if (load.source !== "tms") {
    return { ok: false, status: 409, code: "not_a_mcleod_load", message: "Only a McLeod load is dispatched" };
  }
  if (!isDispatchable(load)) {
    return { ok: false, status: 409, code: "load_closed", message: "This load is already delivered or canceled" };
  }
  const driver = driverRes.data as
    | { id: string; full_name: string; status: string; user_id: string | null; app_access_enabled: boolean | null }
    | null;
  if (!driver || driver.status !== "active") {
    return { ok: false, status: 422, code: "unknown_driver", message: "That driver is not an active driver here" };
  }
  // §40.25(j) (0237): a driver who owes §40.305 return-to-duty documentation may not be used for a
  // safety-sensitive function, and since D-LMR5 Dispatch is the act that puts somebody on a load. The
  // gate used to sit on create, edit and assign; LR6 retired all three, so it moved here rather than
  // leave with them. In `prepare`, so the preview refuses before anyone reads a text they cannot send.
  // The words name no regulation and no fact (D-UI9): a dispatcher is not entitled to the §382.401(a)
  // record behind them.
  if (await returnToDutyBlocked(admin, orgId, driver.id)) {
    return { ok: false, status: 409, code: RETURN_TO_DUTY_BLOCK.code, message: RETURN_TO_DUTY_BLOCK.dispatch };
  }

  const org = orgRes.data as { name?: string; operating_hours?: object | null } | null;
  const stops = ((stopsRes.data ?? []) as {
    seq: number;
    kind: string;
    name: string | null;
    location_name: string | null;
    city: string | null;
    state: string | null;
    appointment_start: string | null;
  }[])
    .filter((s) => s.kind === "pickup" || s.kind === "dropoff")
    .map<DispatchSmsStop>((s) => ({
      seq: s.seq,
      kind: s.kind as DispatchSmsStop["kind"],
      name: s.location_name ?? s.name ?? "",
      city: s.city,
      state: s.state,
      appointmentStart: s.appointment_start,
    }));

  return {
    ok: true,
    data: {
      loadId: load.id,
      driverId: driver.id,
      driverName: driver.full_name,
      body: composeLoadDispatchSms({
        carrierName: org?.name ?? "Dispatch",
        loadRef: load.ref,
        truck: unit(load.vehicles),
        trailer: unit(load.trailers),
        stops,
        timeZone: organizationTimezone(org?.operating_hours),
      }),
      smsHeldBecause: smsHold(env),
      inApp: driverHasAppLogin(driver),
      // The same derivations the load page reads after Send (dispatchFacts.ts), so the preview's
      // "nobody will see it" and the page's agree.
      reachable: dispatchReachable(load, driver),
      seatNote: dispatchSeatNote(load, driver.id),
    },
  };
}

/** The modal's preview: the exact text Send would store, and whether it would be texted. */
export async function previewLoadDispatch(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  loadId: string,
  driverId: string,
): Promise<DispatchResult<LoadDispatchPreview>> {
  return prepare(admin, env, orgId, loadId, driverId);
}

/** Send: one `load_dispatches` row, its SMS outcome recorded as it is. */
export async function dispatchLoad(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  actorId: string,
  loadId: string,
  driverId: string,
): Promise<DispatchResult<LoadDispatch>> {
  const prepared = await prepare(admin, env, orgId, loadId, driverId);
  if (!prepared.ok) return prepared;
  const p = prepared.data;

  const { data, error } = await admin
    .from("load_dispatches")
    .insert({
      org_id: orgId,
      load_id: p.loadId,
      driver_id: p.driverId,
      sent_by: actorId,
      channel: p.inApp ? "app" : "sms",
      outcome: p.inApp ? "sent" : "not_sent",
      outcome_reason: p.inApp ? null : p.smsHeldBecause,
      recipient: null,
      body: p.body,
      provider_message_id: null,
    })
    .select("id, sent_at")
    .single();
  if (error || !data) throw new Error(`load dispatch insert failed: ${error?.message ?? "no row"}`);

  const row = data as { id: string; sent_at: string };
  if (p.inApp) await tellDriversOfDispatch(admin, orgId, p.loadId, p.driverId, row.id);
  return {
    ok: true,
    data: {
      id: row.id,
      loadId: p.loadId,
      driverId: p.driverId,
      driverName: p.driverName,
      sentBy: actorId,
      sentAt: row.sent_at,
      channel: p.inApp ? "app" : "sms",
      outcome: p.inApp ? "sent" : "not_sent",
      outcomeReason: p.inApp ? null : p.smsHeldBecause,
      body: p.body,
    },
  };
}

/**
 * "New load from dispatch" to the driver the dispatch names and, when that is McLeod's driver, to
 * McLeod's co-driver (O-3) — the same two seats 0655 shows the load to. Keyed per dispatch row and
 * login, so a retried request does not buzz twice and a genuine re-send does. Never fails the Send:
 * `notify` swallows its own errors, and a seat without a login is simply not told.
 */
async function tellDriversOfDispatch(
  admin: SupabaseClient,
  orgId: string,
  loadId: string,
  driverId: string,
  dispatchId: string,
): Promise<void> {
  const { data } = await admin
    .from("loads")
    .select("ref, driver_id, co_driver_id")
    .eq("org_id", orgId)
    .eq("id", loadId)
    .maybeSingle();
  const load = data as { ref: string; driver_id: string | null; co_driver_id: string | null } | null;
  // The same seats the office's "Seen by" reads (`dispatchSeats`, 0655's O-3 rule) — one definition.
  const seats = load ? dispatchSeats(load, driverId) : [driverId];
  for (const seat of seats) {
    const userId = await loginForDriver(admin, orgId, seat);
    if (!userId) continue;
    await notify(admin, {
      orgId,
      userId,
      category: "load_offered",
      title: "New load from dispatch",
      body: load?.ref ? `Load ${load.ref} is in your app.` : "A new load is in your app.",
      entityType: "load",
      entityId: loadId,
      dedupeKey: `load_dispatch:${dispatchId}:${userId}`,
    });
  }
}

type Named = { full_name: string } | { full_name: string }[] | null;

/**
 * Every dispatch of these loads, newest first per load (the order `auth_dispatched_load_ids` reads,
 * 0371), for the board's "Sent to …" and the load page's history. One read for the whole page of loads.
 */
export async function dispatchesByLoad(
  admin: SupabaseClient,
  orgId: string,
  loadIds: string[],
): Promise<Map<string, LoadDispatchSummary[]>> {
  const out = new Map<string, LoadDispatchSummary[]>();
  if (loadIds.length === 0) return out;
  // In id chunks (IN_LIST_CHUNK): the board passes every McLeod load, and one `.in()` over 454 of them
  // overflowed Node 22's header limit — this read threw "fetch failed" and took the Loads board down
  // (2026-10-09). Each chunk is newest-first by itself, and a load's dispatches all sit in one chunk —
  // which is why the chunks may overlap (`mapChunks`, results in chunk order): one after another they
  // were ~4.5 s of the Loads page's 17 (measured 2026-11-23).
  const rows = (
    await mapChunks(loadIds, async (ids) => {
      const { data, error } = await admin
        .from("load_dispatches")
        .select("id, load_id, driver_id, sent_at, channel, outcome, outcome_reason, drivers(full_name)")
        .eq("org_id", orgId)
        .in("load_id", ids)
        .order("sent_at", { ascending: false })
        .order("id", { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown[];
    })
  ).flat();
  const typed = rows as {
    id: string;
    load_id: string;
    driver_id: string;
    sent_at: string;
    channel: LoadDispatchSummary["channel"];
    outcome: LoadDispatchSummary["outcome"];
    outcome_reason: string | null;
    drivers: Named;
  }[];
  // T1 N-9: "Seen by driver", whether anybody's app shows it, McLeod's seats, the phone's last contact.
  const facts = await readDispatchFacts(admin, orgId, typed);
  for (const r of typed) {
    const name = Array.isArray(r.drivers) ? (r.drivers[0]?.full_name ?? null) : (r.drivers?.full_name ?? null);
    const list = out.get(r.load_id) ?? [];
    const f = facts.get(r.id);
    list.push({
      id: r.id,
      driverId: r.driver_id,
      driverName: name,
      sentAt: r.sent_at,
      channel: r.channel,
      outcome: r.outcome,
      outcomeReason: r.outcome_reason,
      acknowledgements: f?.acknowledgements ?? [],
      seats: f?.seats ?? [{ driverId: r.driver_id, driverName: name }],
      reachable: f?.reachable ?? { ok: false, reason: "closed" },
      seatNote: f?.seatNote ?? null,
      lastContactAt: f?.lastContactAt ?? null,
      runningLate: f?.runningLate ?? null,
    });
    out.set(r.load_id, list);
  }
  return out;
}
