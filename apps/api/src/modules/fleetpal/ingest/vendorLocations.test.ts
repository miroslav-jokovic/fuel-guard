import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { FleetpalClient } from "../client.js";
import { runIngest } from "./run.js";
import { vendorLocationsIngest } from "./vendorLocations.js";

/**
 * The vendor-location ingest (REPAIR-SEARCH-PLAN.md RS1). 0672's matrix proves the DATABASE keeps a
 * repair shop's phone and refuses one on a parts-only store; this proves what the database cannot see:
 * that the sweep asks the right endpoint, sends the stager what the owner's ruling needs and nothing
 * more (no email), keeps `type` as the `kinds` array, and moves its watermark from the rows.
 */

const ORG = "11111111-1111-1111-1111-111111111111";

/** The live shape, read 2026-11-30 (field names from `/v1/vendor-locations/`; values invented). */
const store = (over: Record<string, unknown> = {}) => ({
  url: "https://openapi.fleetpal.io/v1/vendor-locations/LovGulf1",
  id: "LovGulf1",
  vendor: "Vlove001",
  name: "Love's 0595 Gulfport",
  type: ["REPAIR_SERVICES", "PARTS_SUPPLY"],
  email: "store595@example.test",
  website: "https://www.loves.com",
  phone: "(228) 555-0100",
  address: "9351 Canal Rd",
  address_2: "",
  city: "Gulfport",
  state: "MS",
  zip_code: "39503",
  country: "USA",
  archived: null,
  created: "2025-01-02T10:00:00Z",
  updated: "2026-11-20T10:00:00Z",
  ...over,
});

const page = (results: unknown[]) => ({ count: results.length, next: null, previous: null, results });

function clientWith(bodies: unknown[]) {
  const urls: string[] = [];
  let i = 0;
  const impl = (async (input: unknown) => {
    urls.push(String(input));
    const body = bodies[Math.min(i++, bodies.length - 1)];
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  return { client: new FleetpalClient({ apiKey: "fp_test_key", baseUrl: "https://openapi.fleetpal.io", fetchImpl: impl }), urls };
}

const recorder = (state: Record<string, unknown>[] = []) =>
  createSupabaseRecorder({
    tables: { fleetpal_sync_state: () => ({ data: state, error: null }) },
    rpc: () => ({ data: 1, error: null }),
  });

describe("vendor-location ingest", () => {
  it("walks /v1/vendor-locations/ and stages through stage_fleetpal_vendor_locations for the org it was given", async () => {
    const { client, urls } = clientWith([page([store()])]);
    const rec = recorder();
    const result = await runIngest({ admin: rec.client, client, orgId: ORG }, vendorLocationsIngest);

    expect(urls[0]).toContain("/v1/vendor-locations/");
    expect(result).toMatchObject({ resource: "vendor-locations", fetched: 1, staged: 1, error: null });
    const call = rec.rpcs().find((c) => c.fn === "stage_fleetpal_vendor_locations");
    expect((call?.args as { p_org: string }).p_org).toBe(ORG);
    expectOrgScoped(rec, ORG);
  });

  it("sends the repair shop's phone, street and website, the store's kinds as an array, and its vendor id", async () => {
    const { client } = clientWith([page([store()])]);
    const rec = recorder();
    await runIngest({ admin: rec.client, client, orgId: ORG }, vendorLocationsIngest);
    const [row] = (rec.rpcs()[0]?.args as { p_rows: Record<string, unknown>[] }).p_rows;
    expect(row).toMatchObject({
      fleetpal_id: "LovGulf1",
      vendor_fleetpal_id: "Vlove001",
      name: "Love's 0595 Gulfport",
      kinds: ["REPAIR_SERVICES", "PARTS_SUPPLY"],
      phone: "(228) 555-0100",
      address: "9351 Canal Rd",
      website: "https://www.loves.com",
      city: "Gulfport",
      zip_code: "39503",
      archived_at: null,
      vendor_updated_at: "2026-11-20T10:00:00Z",
    });
  });

  it("⚠ never sends an email — no column holds one and nothing in the plan emails a shop (D-IRS1)", async () => {
    const { client } = clientWith([page([store()])]);
    const rec = recorder();
    await runIngest({ admin: rec.client, client, orgId: ORG }, vendorLocationsIngest);
    const [row] = (rec.rpcs()[0]?.args as { p_rows: Record<string, unknown>[] }).p_rows;
    expect(Object.keys(row ?? {})).not.toContain("email");
    expect(JSON.stringify(row)).not.toContain("store595@example.test");
  });

  it("asks only for what changed once a watermark exists, and moves it to the newest row it staged", async () => {
    const { client, urls } = clientWith([page([store({ updated: "2026-11-25T08:00:00Z" })])]);
    const rec = recorder([{ resource: "vendor-locations", watermark: "2026-11-01T00:00:00Z", window_end: null, last_run_at: null, last_error: null, rows_seen: 0 }]);
    const result = await runIngest({ admin: rec.client, client, orgId: ORG }, vendorLocationsIngest);
    expect(urls[0]).toContain("updated_after=2026-11-01T00%3A00%3A00Z");
    expect(result.advancedTo).toBe("2026-11-25T08:00:00Z");
  });

  it("an archived store is staged with its archive date — old purchase orders still name it", async () => {
    const { client } = clientWith([page([store({ archived: "2026-11-29T00:00:00Z" })])]);
    const rec = recorder();
    await runIngest({ admin: rec.client, client, orgId: ORG }, vendorLocationsIngest);
    const [row] = (rec.rpcs()[0]?.args as { p_rows: Record<string, unknown>[] }).p_rows;
    expect(row?.archived_at).toBe("2026-11-29T00:00:00Z");
  });
});
