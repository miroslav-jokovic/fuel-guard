import { afterEach, describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { testEnv } from "../../../testing/testEnv.js";
import { NoSamsaraTokenError } from "../samsaraVehicleSync.js";
import { forgetDvirDefectTypes, readDvirDefectTypeLabels } from "./defectTypes.js";

const ORG = "org-1";
const env = testEnv({ SAMSARA_MAX_RPS: 1000, SAMSARA_MAX_RETRIES: 0, SAMSARA_REQUEST_TIMEOUT_MS: 0 });
const withToken = () => createSupabaseRecorder({ tables: { integration_credentials: [{ samsara_api_token: "tok", enabled: true }] } });

// The live shape of `/defect-types` (2026-12-09); ids are made up.
function samsara(pages: unknown[][], status = 200) {
  const calls: URL[] = [];
  const fetchImpl = (async (input: URL | string) => {
    const url = new URL(String(input));
    calls.push(url);
    if (status !== 200) return new Response("{}", { status });
    const n = Number(url.searchParams.get("after") ?? 0);
    const more = n + 1 < pages.length;
    return new Response(JSON.stringify({ data: pages[n], pagination: { hasNextPage: more, endCursor: more ? String(n + 1) : "" } }));
  }) as typeof fetch;
  return { calls, fetchImpl };
}
const type = (id: string, label: unknown) => ({ id, label, sectionType: "exteriorFront", createdAtTime: "2024-01-01T00:00:00Z" });

afterEach(() => forgetDvirDefectTypes());

describe("readDvirDefectTypeLabels", () => {
  it("reads every page of the org's catalogue into id → trimmed label, skipping rows without a label", async () => {
    const rec = withToken();
    const s = samsara([[type("t-1", " Tires "), type("t-2", "")], [type("t-3", "Battery"), { id: "t-4" }]]);
    const out = await readDvirDefectTypeLabels(rec.client, env, ORG, { fetchImpl: s.fetchImpl });
    expect([...out]).toEqual([["t-1", "Tires"], ["t-3", "Battery"]]);
    expect(s.calls.map((u) => [u.pathname, u.searchParams.get("limit"), u.searchParams.get("after")])).toEqual([
      ["/defect-types", "512", null],
      ["/defect-types", "512", "1"],
    ]);
    expectOrgScoped(rec, ORG);
  });

  it("holds a read for six hours per org, then reads again", async () => {
    const s = samsara([[type("t-1", "Tires")]]);
    let t = 0;
    const now = () => t;
    await readDvirDefectTypeLabels(withToken().client, env, ORG, { fetchImpl: s.fetchImpl, now });
    t = 6 * 3_600_000 - 1;
    await readDvirDefectTypeLabels(withToken().client, env, ORG, { fetchImpl: s.fetchImpl, now });
    expect(s.calls).toHaveLength(1);
    await readDvirDefectTypeLabels(withToken().client, env, "org-2", { fetchImpl: s.fetchImpl, now });
    expect(s.calls).toHaveLength(2);
    t = 6 * 3_600_000;
    await readDvirDefectTypeLabels(withToken().client, env, ORG, { fetchImpl: s.fetchImpl, now });
    expect(s.calls).toHaveLength(3);
  });

  it("throws on a refused read and does not hold the failure", async () => {
    await expect(readDvirDefectTypeLabels(withToken().client, env, ORG, { fetchImpl: samsara([], 403).fetchImpl })).rejects.toThrow("answered 403");
    const ok = samsara([[type("t-1", "Tires")]]);
    expect((await readDvirDefectTypeLabels(withToken().client, env, ORG, { fetchImpl: ok.fetchImpl })).get("t-1")).toBe("Tires");
  });

  it("refuses without the org's token, before Samsara is asked", async () => {
    const s = samsara([[]]);
    const rec = createSupabaseRecorder({ tables: { integration_credentials: [] } });
    await expect(readDvirDefectTypeLabels(rec.client, testEnv({ SAMSARA_API_TOKEN: undefined }), ORG, { fetchImpl: s.fetchImpl })).rejects.toBeInstanceOf(NoSamsaraTokenError);
    expect(s.calls).toHaveLength(0);
  });
});
