import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readShadowDays } from "./shadowDays.js";
import { eqOf } from "./weekReads.fixture.js";

/**
 * ORC-I2's Shadow-day count (D-ORC59 (2), D-ORC111), from the records: a week in Chicago laid out so each rule in
 * shadowDays.ts's header has a day that passes it and a day that fails it. Timestamps are written as PostgREST
 * writes them (`+00:00`).
 */
const ORG = "00000000-0000-4000-8000-0000000000a1";
const ZONE = "America/Chicago";

const TURNS = [
  { created_at: "2026-12-10T05:30:00+00:00" }, // 12-09 23:30 in Chicago: counts for the 9th, not the 10th
  { created_at: "2026-12-10T15:00:00+00:00" },
  { created_at: "2026-12-10T16:00:00+00:00" }, // a second turn on the 10th: still one day
  { created_at: "2026-12-11T15:00:00+00:00" },
  { created_at: "2026-12-12T15:00:00+00:00" },
  { created_at: "2026-12-13T15:00:00+00:00" },
  // 12-08 has none (the worker never woke: no idle past the rails) and 12-14 none
];
const PROMOTIONS = [
  { playbook_key: "*", to_mode: "act", created_at: "2026-11-01T12:00:00+00:00" }, // a cap above Watch lowers nothing
  { playbook_key: "idling", to_mode: "act", created_at: "2026-12-12T00:00:00+00:00" }, // 12-11 18:00: the 11th was not all Shadow
  { playbook_key: "idling", to_mode: "watch", created_at: "2026-12-12T22:00:00+00:00" }, // the 12th began On, and changed
];

/** A release live before the week: every day of it may count. */
const LONG_AGO = "2026-11-01T00:00:00Z";

function world(promotions: unknown[] = PROMOTIONS) {
  return createSupabaseRecorder({ tables: { ops_playbook_steps: TURNS, ops_promotions: promotions } });
}

describe("readShadowDays (ORC-I2, D-ORC59, D-ORC111)", () => {
  it("counts the carrier days with a turn, in Shadow from start to end, and nothing else", async () => {
    expect(await readShadowDays(world().client, ORG, "idling", "2026-12-08", "2026-12-14", ZONE, LONG_AGO)).toEqual(["2026-12-09", "2026-12-10", "2026-12-13"]);
  });

  it("counts only days begun after the release that put the worker in Shadow went live — not its own day, whatever turns it took (D-ORC111)", async () => {
    // Live at 06:17 Chicago on the 10th: the 9th's turns ran under the release before, and the 10th began under it.
    expect(await readShadowDays(world().client, ORG, "idling", "2026-12-08", "2026-12-14", ZONE, "2026-12-10T12:17:31.926Z")).toEqual(["2026-12-13"]);
    await expect(readShadowDays(world().client, ORG, "idling", "2026-12-08", "2026-12-14", ZONE, "not a date")).rejects.toThrow(/not an instant/);
  });

  it("a cap at Off before the day takes it out of Shadow", async () => {
    const capped = [{ playbook_key: "*", to_mode: "off", created_at: "2026-12-01T12:00:00+00:00" }];
    expect(await readShadowDays(world(capped).client, ORG, "idling", "2026-12-08", "2026-12-14", ZONE, LONG_AGO)).toEqual([]);
  });

  it("reads only this org's records, this playbook's turns and switch changes, up to the window's end", async () => {
    const rec = world();
    await readShadowDays(rec.client, ORG, "idling", "2026-12-08", "2026-12-14", ZONE, LONG_AGO);
    expectOrgScoped(rec, ORG);
    const [steps] = rec.forTable("ops_playbook_steps");
    expect(eqOf(steps!).get("detail->>playbook")).toBe("idling");
    expect(eqOf(steps!).get("kind")).toBe("turn");
    const [promotions] = rec.forTable("ops_promotions");
    expect(promotions!.ops.find((o) => o.method === "in")?.args).toEqual(["playbook_key", ["idling", "*"]]);
    expect(promotions!.ops.find((o) => o.method === "lt")?.args).toEqual(["created_at", "2026-12-15T06:00:00.000Z"]);
  });

  it("a failed read fails the count rather than reading as no Shadow days", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_playbook_steps: TURNS, ops_promotions: { data: null, error: { message: "boom" } } } });
    await expect(readShadowDays(rec.client, ORG, "idling", "2026-12-08", "2026-12-14", ZONE, LONG_AGO)).rejects.toThrow(/boom/);
  });
});
