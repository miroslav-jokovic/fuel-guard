import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { IdleRangeTooLongError, readIdleEpisodeList } from "./idleEpisodeReads.js";

/** Follow-ups › Idling's read (IDLE-TEXTS-PLAN IT4, D-IT11). */
const ORG = "org-1";
// 8:30 pm on Dec 1 in Chicago is already Dec 2 in UTC: "today" must still start at Chicago's midnight.
const EVENING = new Date("2026-12-02T02:30:00Z");

function recorder() {
  return createSupabaseRecorder({
    tables: {
      organizations: [{ operating_hours: { tz: "America/Chicago" } }],
      idle_text_settings: [],
      idle_episodes: [{
        id: "e1", vehicle_id: "v1", driver_id: "d1", idle_since: "2026-12-01T23:00:00Z", started_lat: 42, started_lng: -88, state: "IL",
        ended_at: null, end_reason: null, idle_minutes: 40, decision: "would_text", hold_reason: "not_due", samsara_incident_url: "https://cloud.samsara.com/x",
      }],
      vehicles: [{ id: "v1", unit_number: "816" }],
      drivers: [{ id: "d1", full_name: "Ana Diaz", phone: "7085550123" }],
      idle_texts: [{ episode_id: "e1", kind: "first", mode: "watch", decided_at: "2026-12-01T23:20:00Z", body: "Silvicom: truck 816…" }],
    },
  });
}

describe("readIdleEpisodeList", () => {
  it("lists the carrier's today with unit, driver, decision and the texts decided, all org-scoped", async () => {
    const rec = recorder();
    const list = await readIdleEpisodeList(rec.client, ORG, {}, EVENING);
    expect(list.mode).toBe("watch");
    expect(list.truncated).toBe(false);
    expect(list.episodes[0]).toMatchObject({
      id: "e1", unit: "816", driverName: "Ana Diaz", decision: "would_text", holdReason: "not_due",
      texts: [{ kind: "first", mode: "watch", at: "2026-12-01T23:20:00Z", body: "Silvicom: truck 816…" }],
    });
    // Chicago's midnight of Dec 1 (06:00Z), not UTC's of Dec 2.
    const since = rec.forTable("idle_episodes")[0]!.filters().find((f) => f.col === "idle_since");
    expect(since?.val).toBe("2026-12-01T06:00:00.000Z");
    expectOrgScoped(rec, ORG);
  });

  it("reads the picked From/To as the carrier's days, both ends included", async () => {
    const rec = recorder();
    await readIdleEpisodeList(rec.client, ORG, { from: "2026-11-25", to: "2026-12-01" }, EVENING);
    const ops = rec.forTable("idle_episodes")[0]!.ops;
    expect(ops).toEqual(expect.arrayContaining([{ method: "gte", args: ["idle_since", "2026-11-25T06:00:00.000Z"] }, { method: "lt", args: ["idle_since", "2026-12-02T06:00:00.000Z"] }]));
    // The stops' texts are read by date from the window's start, not by a list of every episode id.
    expect(rec.forTable("idle_texts")[0]!.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }, { col: "decided_at", val: "2026-11-25T06:00:00.000Z" }]));
    expectOrgScoped(rec, ORG);
  });

  it("refuses more than a month at a time rather than truncating it", async () => {
    await expect(readIdleEpisodeList(recorder().client, ORG, { from: "2026-10-01", to: "2026-12-01" }, EVENING)).rejects.toBeInstanceOf(IdleRangeTooLongError);
    await expect(readIdleEpisodeList(recorder().client, ORG, { from: "2026-11-01", to: "2026-12-01" }, EVENING)).resolves.toBeTruthy();
  });
});
