import type { SupabaseClient } from "@supabase/supabase-js";
import {
  MEDSTOP_NO_GENDER_REFUSAL,
  MEDSTOP_ORDER_ROSTER,
  MEDSTOP_ORDER_SERVICE_CODE,
  buildMedstopOrderPayload,
  medstopDonorGender,
  medstopOrderIsObserved,
  medstopOrderRefusal,
  medstopSiteObserved,
  medstopRequestIsOpen,
  medstopRequestService,
  medstopTestOutcome,
  medstopWireTime,
  type CalendarDay,
  type MedstopDonorGender,
  type MedstopOrderInput,
  type MedstopOrderPreview,
  type MedstopOrderRoster,
  type MedstopOrderablePerson,
  type MedstopSite,
} from "@silvicom/shared";
import { readVehiclePositions } from "../samsara/index.js";
import { MedstopClient, MedstopError } from "./client.js";
import { getApiKey, getCredential } from "./credentials.js";
import { readRosterDrivers } from "./sync.js";

/**
 * Ordering a Med-Stop test (MEDSTOP-PLAN.md §7A.4, batch UX3). The drawer previews, the office
 * confirms, and this file places the order — after checking, in this order, everything that would
 * make it wrong:
 *
 *   1. Ordering is switched on for this org (0468, D-MSUX2) and the office contact is set (D-MSUX5).
 *   2. The person is on the Med-Stop roster the reason belongs to (`MEDSTOP_ORDER_ROSTER`: ACTIVE for a
 *      working driver's test, APPLICANT for pre-employment — UX4) and matched by licence or name+DOB to
 *      our driver of the same standing (R3) — a name-only match never orders a test on somebody.
 *   3. A random test comes from an OPEN selection of that same person and test, not yet ordered.
 *   4. Med-Stop holds no unfinished order for that person and test — asked LIVE, because the mirror is
 *      up to an hour old and a second order is a second bill (§7A.4: "refuses a second open order").
 *   5. The collection day is today … +30 (`medstopOrderRefusal`).
 *   5b. A recollection (MSO3, D-MSO4) repeats THIS person's negative-dilute DRUG test — read from the mirror,
 *       never taken on the browser's word, so "observed by choice" cannot be bolted onto any order.
 *   6. An observed order (return-to-duty, follow-up drug test — UX5d — or a recollection the office chose
 *      to have observed) is for a donor whose gender
 *      Med-Stop's own record holds, read LIVE and never kept (Q-MSUX10): without it no site can be
 *      matched to an observer, so the order is refused before it is billed.
 *
 * Preview and place run the same checks and build the payload with the same shared function, so the
 * preview is what is sent. Only placing fetches a request form (Med-Stop issues the request id there)
 * and POSTs it — once (`client.write`, never retried).
 */

export type OrderRefusal = { status: 400 | 404 | 409 | 502; code: string; message: string };
const refuse = (status: OrderRefusal["status"], code: string, message: string): { refusal: OrderRefusal } => ({ refusal: { status, code, message } });

/** A client for this org, or the reason there is none. Ordering needs the connection on AND ordering on. */
export async function orderClient(
  admin: SupabaseClient,
  env: Parameters<typeof getApiKey>[1],
  orgId: string,
): Promise<{ client: MedstopClient; contact: { email: string; phone: string } } | { refusal: OrderRefusal }> {
  const credential = await getCredential(admin, orgId);
  if (!credential?.ordersEnabled)
    return refuse(409, "medstop_orders_off", "Ordering tests is switched off. An admin turns it on under Settings › Med-Stop integration.");
  if (!credential.orderContactEmail || !credential.orderContactPhone)
    return refuse(409, "medstop_contact_missing", "Add the office's e-mail and phone under Settings › Med-Stop integration first — every order carries them instead of the driver's.");
  const key = await getApiKey(admin, env, orgId);
  if (!key) return refuse(409, "medstop_not_connected", "Med-Stop is not connected or is switched off.");
  return {
    client: new MedstopClient({ apiKey: key.apiKey, baseUrl: key.baseUrl, maxRetries: 1 }),
    contact: { email: credential.orderContactEmail, phone: credential.orderContactPhone },
  };
}

/**
 * The people the drawer may order for on one roster: certain match (R3), and OUR record agrees — an
 * active driver for Med-Stop's active roster, an applicant (not archived) for its applicant roster. A
 * person hired here but still an applicant in Med-Stop is on neither list until the two agree.
 */
export async function orderablePeople(admin: SupabaseClient, orgId: string, roster: MedstopOrderRoster = "active"): Promise<MedstopOrderablePerson[]> {
  const { data, error } = await admin
    .from("medstop_employees")
    .select("medstop_id, roster, driver_id, match_rule")
    .eq("org_id", orgId)
    .eq("roster", roster)
    .in("match_rule", ["licence", "name_dob"])
    .not("driver_id", "is", null)
    .limit(1000);
  if (error) throw new Error(`medstop_employees read failed: ${error.message}`);
  const names = new Map((await readRosterDrivers(admin, orgId)).filter((d) => d.status === roster && !d.archived).map((d) => [d.id, d.fullName]));
  // The query's filters, held again here: this list decides who can be ordered a billed test on.
  return (data ?? [])
    .filter((e) => e.roster === roster && (e.match_rule === "licence" || e.match_rule === "name_dob") && names.has(e.driver_id as string))
    .map((e) => ({ medstopId: e.medstop_id as string, driverId: e.driver_id as string, name: names.get(e.driver_id as string)! }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The truck a driver is assigned to, and its newest fix — for "find a site near the truck". */
export async function truckPositionOf(admin: SupabaseClient, orgId: string, driverId: string): Promise<{ lat: number; lng: number; where: string | null } | null> {
  const { data, error } = await admin.from("vehicles").select("id").eq("org_id", orgId).eq("assigned_driver_id", driverId).limit(5);
  if (error) throw new Error(`vehicles read failed: ${error.message}`);
  const trucks = new Set((data ?? []).map((v) => v.id as string));
  if (trucks.size === 0) return null;
  const fix = (await readVehiclePositions(admin, orgId)).rows.find((r) => trucks.has(r.vehicle_id));
  return fix ? { lat: fix.lat, lng: fix.lng, where: fix.formatted_location } : null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
// Med-Stop sends `rating` as a string ("5", measured 2026-11-19); a number is taken as it comes.
const ratingOf = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * The donor's gender from Med-Stop's own employee record (`GET /Employee/{id}`, `gender` in capitals —
 * measured 2026-10-13). Returned to the caller and dropped: it is never written, logged, audited or
 * sent to the browser (Q-MSUX10). `null` when Med-Stop holds none, or anything but MALE / FEMALE.
 */
export async function donorGenderOf(client: MedstopClient, medstopId: string): Promise<MedstopDonorGender | null> {
  const record = (await client.read(`/Employee/${encodeURIComponent(medstopId)}`)) as { data?: { gender?: unknown } } | null;
  return medstopDonorGender(record?.data?.gender);
}

/**
 * The site search's `observed` filter for one planned test: "N" unless the test is observed, then the
 * donor's own observer gender. The donor must be orderable on the active roster (R3) — the gender of
 * anybody else is not read at all.
 */
export async function siteObservedFor(
  admin: SupabaseClient,
  client: MedstopClient,
  orgId: string,
  q: Pick<MedstopOrderInput, "reason" | "service" | "observed"> & { medstopId?: string },
): Promise<{ observed: "N" | "M" | "F"; eeid?: string } | { refusal: OrderRefusal }> {
  if (!medstopOrderIsObserved(q)) return { observed: "N" };
  if (!q.medstopId) return refuse(400, "bad_request", "Pick the driver first — an observed collection's site depends on who is tested.");
  const roster = MEDSTOP_ORDER_ROSTER[q.reason];
  if (!(await orderablePeople(admin, orgId, roster)).some((p) => p.medstopId === q.medstopId))
    return refuse(404, "medstop_person_unknown", "This person is not on Med-Stop's active roster with a licence or date-of-birth match, so a test cannot be ordered from here.");
  const gender = await donorGenderOf(client, q.medstopId);
  if (!gender) return refuse(409, "medstop_gender_missing", MEDSTOP_NO_GENDER_REFUSAL);
  return { observed: medstopSiteObserved(true, gender), eeid: q.medstopId };
}

/**
 * Collection sites near a ZIP or a point, ranked by Med-Stop (its own sites first, then distance, rating).
 * The time goes in Med-Stop's 12-hour form (`medstopWireTime`) — "16:00" is refused. A refusal comes back
 * in Med-Stop's words, as a refusal: before 2026-11-19 it was thrown, and the office read "Malformed request".
 */
export async function findSites(
  client: MedstopClient,
  q: { service: MedstopOrderInput["service"]; requestDate: string; requestTime: string; observed: "N" | "M" | "F"; eeid?: string } & ({ zip: string } | { lat: number; lng: number }),
): Promise<{ sites: MedstopSite[]; origin: { lat: number; lng: number } | null } | { refusal: OrderRefusal }> {
  const params = new URLSearchParams({
    service: MEDSTOP_ORDER_SERVICE_CODE[q.service], dotstatus: "Y", observed: q.observed, requestdate: q.requestDate, requesttime: medstopWireTime(q.requestTime),
    ...(q.eeid ? { eeid: q.eeid } : {}),
    ...("zip" in q ? { zip: q.zip } : { lat: String(q.lat), lng: String(q.lng) }),
  });
  let body: { rows?: unknown[][]; data?: { lat?: unknown; lng?: unknown } } | null;
  try {
    body = (await client.read(`/Request/location?${params}`)) as typeof body;
  } catch (e) {
    if (e instanceof MedstopError && e.kind === "validation") return refuse(502, "medstop_sites_refused", `Med-Stop refused the site search: ${e.message}`);
    throw e;
  }
  const rows = (body?.rows?.[0] ?? []) as Array<Record<string, unknown>>;
  // A place Med-Stop cannot find answers 200 with ONE row `{ id: "", text: "LOCATION NOT FOUND" }` (measured
  // 2026-11-19, ZIP 00000 and 99950) — said as such, not as "0 sites near ZIP 00000".
  if (rows.length > 0 && rows.every((r) => !text(r.id)) && rows.some((r) => /location not found/i.test(text(r.text) ?? "")))
    return refuse(404, "medstop_location_not_found", "Med-Stop could not find that place. Check the ZIP, or search near the driver's truck.");
  // The search's centre: Med-Stop resolves a ZIP and echoes its `lat`/`lng` in `data` (strings, measured
  // 2026-11-30 — ZIP 60601 → "41.8858", "-87.6181"); a truck search already knows its point.
  const lat = Number("lat" in q ? q.lat : body?.data?.lat), lng = Number("lng" in q ? q.lng : body?.data?.lng);
  const origin = Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) ? { lat, lng } : null;
  const sites = rows
    .filter((r) => text(r.id))
    .map((r) => ({
      id: text(r.id)!, name: text(r.name) ?? "Unnamed site", address: text(r.address), city: text(r.city), state: text(r.state),
      zip: text(r.zip), booked: typeof r.requests === "number" ? r.requests : null,
      preferred: text(r.pref)?.toUpperCase() === "Y", rating: ratingOf(r.rating),
    }));
  return { sites, origin };
}

/** Checks 2–6, and the exact payload. Shared by preview and place, so they cannot disagree. */
export async function prepareOrder(
  admin: SupabaseClient,
  client: MedstopClient,
  contact: { email: string; phone: string },
  orgId: string,
  input: MedstopOrderInput,
  today: CalendarDay,
): Promise<MedstopOrderPreview | { refusal: OrderRefusal }> {
  const day = medstopOrderRefusal(input, today);
  if (day) return refuse(400, "medstop_order_day", day);

  const roster = MEDSTOP_ORDER_ROSTER[input.reason];
  const person = (await orderablePeople(admin, orgId, roster)).find((p) => p.medstopId === input.medstopId);
  if (!person)
    return refuse(
      404,
      "medstop_person_unknown",
      roster === "applicant"
        ? "This applicant is not on Med-Stop's applicant roster with a licence or date-of-birth match, so a pre-employment test cannot be ordered from here. Add them in Med-Stop first."
        : "This person is not on Med-Stop's active roster with a licence or date-of-birth match, so a test cannot be ordered from here.",
    );

  if (input.recollectionOf) {
    const { data, error } = await admin
      .from("medstop_tests")
      .select("employee_medstop_id, service, status, result")
      .eq("org_id", orgId)
      .eq("medstop_id", input.recollectionOf)
      .maybeSingle();
    if (error) throw new Error(`medstop_tests read failed: ${error.message}`);
    const t = data as { employee_medstop_id: string | null; service: string | null; status: string | null; result: string | null } | null;
    if (!t || t.employee_medstop_id !== input.medstopId || medstopRequestService({ service: t.service }) !== "drug" || medstopTestOutcome(t) !== "negative_dilute")
      return refuse(409, "medstop_recollection_not_dilute", "A recollection is ordered on this person's own negative-dilute drug result, and that is not one.");
  }

  if (input.selectionId) {
    const { data, error } = await admin
      .from("medstop_selections")
      .select("employee_medstop_id, service, status, request_medstop_id")
      .eq("org_id", orgId)
      .eq("medstop_id", input.selectionId)
      .maybeSingle();
    if (error) throw new Error(`medstop_selections read failed: ${error.message}`);
    const s = data as { employee_medstop_id: string | null; service: string | null; status: string | null; request_medstop_id: string | null } | null;
    if (!s || s.employee_medstop_id !== input.medstopId || (s.status ?? "").toUpperCase() !== "OPEN")
      return refuse(409, "medstop_selection_not_open", "That random selection is not open for this person any more.");
    if (s.request_medstop_id) return refuse(409, "medstop_selection_ordered", "A test is already ordered for that random selection.");
    if (medstopRequestService({ service: s.service }) !== input.service)
      return refuse(400, "medstop_selection_service", `That selection is for a${input.service === "drug" ? "n alcohol" : " drug"} test.`);
  }

  try {
    const open = (await client.read(`/Request/for/${encodeURIComponent(input.medstopId)}?page=1&pagesize=100`)) as { rows?: unknown[][] } | null;
    const clash = ((open?.rows?.[0] ?? []) as Array<{ status?: string; service?: string; category?: string }>).find(
      (r) => medstopRequestIsOpen(r.status) && medstopRequestService(r) === input.service,
    );
    if (clash)
      return refuse(409, "medstop_order_open", `Med-Stop already has an unfinished ${input.service} test order for ${person.name}. Finish or cancel that one in Med-Stop first.`);
  } catch (e) {
    return refuse(502, "medstop_unreachable", `Could not ask Med-Stop for open orders, so nothing was ordered: ${e instanceof Error ? e.message : String(e)}`);
  }

  if (medstopOrderIsObserved(input)) {
    try {
      if (!(await donorGenderOf(client, input.medstopId))) return refuse(409, "medstop_gender_missing", MEDSTOP_NO_GENDER_REFUSAL);
    } catch (e) {
      return refuse(502, "medstop_unreachable", `Could not read the driver's record in Med-Stop, so nothing was ordered: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return { payload: buildMedstopOrderPayload(input, contact), person };
}

/**
 * The new request's id, from Med-Stop's answer to `POST /Request/new`. Med-Stop's own guide (API-Key-access.md,
 * "schedule a test" walk-through, step 6): "POST /request/new → create; read msg.recordid". Every answer carries
 * a `msg` (an object, or an array on a refusal) with a `recordid` — "" on a read (measured 2026-11-19).
 *
 * NEVER the form's own id. `GET /Request/new/{eeid}` answers with `id` = the EMPLOYEE's id (measured 2026-11-19
 * on a real active driver: id === eeid), so the fallback this replaced — `data.id ?? formId` — would have filed
 * the person's id as the order's: the In-progress row, Cancel order and the hiring step's appointment would all
 * have pointed at a request that does not exist. `data.id` is taken only when it is neither of those ids.
 */
export function placedRequestIdOf(answer: unknown, notThese: readonly string[]): string | null {
  const a = answer as { msg?: unknown; data?: { id?: unknown; recordid?: unknown } } | null;
  const msgs = Array.isArray(a?.msg) ? a.msg : [a?.msg];
  const fromMsg = msgs.map((m) => text((m as { recordid?: unknown } | null)?.recordid)).find((v) => v !== null) ?? null;
  const excluded = new Set(notThese.map((v) => v.toLowerCase()));
  return [fromMsg, text(a?.data?.recordid), text(a?.data?.id)].find((v): v is string => v !== null && !excluded.has(v.toLowerCase())) ?? null;
}

/**
 * When the answer named no request: the one open order of this test for this person. `prepareOrder` refused
 * to place this order while one was open, so an open one now is the one just placed. Null if Med-Stop's list
 * does not settle it (none, or more than one) — the caller then says it cannot name the order, never a wrong id.
 */
async function placedRequestFromList(client: MedstopClient, input: MedstopOrderInput): Promise<string | null> {
  const open = (await client.read(`/Request/for/${encodeURIComponent(input.medstopId)}?page=1&pagesize=100`)) as { rows?: unknown[][] } | null;
  const ours = ((open?.rows?.[0] ?? []) as Array<{ id?: unknown; status?: string; service?: string; category?: string }>).filter(
    (r) => medstopRequestIsOpen(r.status) && medstopRequestService(r) === input.service && text(r.id),
  );
  return ours.length === 1 ? text(ours[0]!.id) : null;
}

/** Place the order: re-check, take Med-Stop's request form, POST it once, then name the request it made. */
export async function placeOrder(
  admin: SupabaseClient,
  client: MedstopClient,
  contact: { email: string; phone: string },
  orgId: string,
  input: MedstopOrderInput,
  today: CalendarDay,
): Promise<({ requestId: string | null } & MedstopOrderPreview) | { refusal: OrderRefusal }> {
  const prepared = await prepareOrder(admin, client, contact, orgId, input, today);
  if ("refusal" in prepared) return prepared;
  let sent: unknown;
  let notIds: string[];
  try {
    // Seeded from the selection when there is one — Med-Stop links that selection to the request.
    const form = (await client.read(`/Request/new/${encodeURIComponent(input.selectionId ?? input.medstopId)}`)) as { data?: { id?: unknown; eeid?: unknown } } | null;
    const formId = text(form?.data?.id);
    if (!formId || text(form?.data?.eeid)?.toLowerCase() !== input.medstopId.toLowerCase())
      return refuse(502, "medstop_form", "Med-Stop did not open a request form for this person, so nothing was ordered.");
    // The form goes back as Med-Stop issued it, its `id` included ("GET the /new form, POST submits it").
    sent = await client.write("POST", "/Request/new", { id: formId, ...prepared.payload });
    notIds = [formId, input.medstopId, ...(input.selectionId ? [input.selectionId] : [])];
  } catch (e) {
    const ambiguous = e instanceof MedstopError && e.kind === "transport";
    return refuse(
      502,
      ambiguous ? "medstop_order_unknown" : "medstop_order_refused",
      ambiguous
        ? "Med-Stop did not answer, so the order may or may not have been placed. Check Med-Stop before ordering again."
        : `Med-Stop refused the order: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  // ⚠ Placed from here on: nothing below may report the order as not placed.
  let requestId = placedRequestIdOf(sent, notIds);
  if (!requestId) {
    try {
      requestId = await placedRequestFromList(client, input);
    } catch (e) {
      console.warn(`[medstop] order placed; its request could not be found: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { requestId, ...prepared };
}
