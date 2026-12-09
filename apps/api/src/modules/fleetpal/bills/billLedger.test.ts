import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { readRunSucceededSteps } from "../../ops/index.js";
import { fileAlreadySettled, openBillMails, readBillMail, settleBillMailHandedOff } from "./billLedger.js";
import { billUnitSubject } from "./billUnitSubject.js";

// RW-B4: the bills worker's ledger reads and its one write, the unit → desk subject read (D-RW49), and the ops
// read of a run's own completed actions. Invented ids throughout (the repository is public).
const ORG = "org-1";
const NOW = new Date("2026-12-09T15:00:00Z");
const row = { id: "bm-1", state: "received", file_sha256: "c".repeat(64), file_name: "bill.pdf", received_at: "2026-12-09T14:00:00Z", first_seen_at: "2026-12-09T14:01:00Z" };

describe("the bills ledger (RW-B4)", () => {
  it("reads one row and the open rows of the one org", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_bill_mails: [row] } });
    expect(await readBillMail(rec.client, ORG, "bm-1")).toEqual({
      id: "bm-1", state: "received", fileSha256: "c".repeat(64), fileName: "bill.pdf", receivedAt: "2026-12-09T14:00:00Z", firstSeenAt: "2026-12-09T14:01:00Z",
    });
    expect(await openBillMails(rec.client, ORG)).toHaveLength(1);
    expect(rec.queries[1]!.filters()).toContainEqual({ col: "state", val: ["received", "failed"] });
    expectOrgScoped(rec, ORG);
  });

  it("asks whether ANOTHER row already placed the same bytes", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_bill_mails: [] } });
    expect(await fileAlreadySettled(rec.client, ORG, "c".repeat(64), "bm-1")).toBe(false);
    expect(rec.queries[0]!.filters()).toEqual(expect.arrayContaining([
      { col: "org_id", val: ORG }, { col: "state", val: ["drafted", "attached", "handed_off"] },
    ]));
    expectOrgScoped(rec, ORG);
  });

  it("settles an open row handed off, with its reason, only from received or failed", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_bill_mails: [{ id: "bm-1" }] } });
    expect(await settleBillMailHandedOff(rec.client, ORG, "bm-1", "no_unit", NOW)).toBe("settled");
    const [w] = rec.writes();
    expect(w!.write).toEqual({
      method: "update",
      payload: { state: "handed_off", hand_off_reason: "no_unit", settled_at: NOW.toISOString(), last_tried_at: NOW.toISOString() },
    });
    expect(w!.filters()).toContainEqual({ col: "state", val: ["received", "failed"] });
    expectOrgScoped(rec, ORG);
  });

  it("a second settle of a row already settled answers so instead of raising (0743: a settled outcome is final)", async () => {
    let n = 0;
    const rec = createSupabaseRecorder({ tables: { repair_bill_mails: () => (n++ === 0 ? [] : [{ ...row, state: "handed_off" }]) } });
    expect(await settleBillMailHandedOff(rec.client, ORG, "bm-1", "no_unit", NOW)).toBe("already_settled");
  });
});

describe("the bill's truck or trailer, as the desk keys it (D-RW49)", () => {
  it("a linked truck is its Samsara id and unit number; every read on the one org", async () => {
    const rec = createSupabaseRecorder({ tables: {
      fleetpal_units: [{ vehicle_id: "veh-1", trailer_id: null }],
      vehicles: [{ samsara_vehicle_id: "281474976710001", unit_number: "T-101" }],
    } });
    expect(await billUnitSubject(rec.client, ORG, "fp-unit-1")).toEqual({ kind: "truck", key: "281474976710001", name: "T-101" });
    expectOrgScoped(rec, ORG);
  });

  it("a linked trailer is its Samsara asset id", async () => {
    const rec = createSupabaseRecorder({ tables: {
      fleetpal_units: [{ vehicle_id: null, trailer_id: "tr-1" }],
      trailers: [{ samsara_asset_id: "281474976720002", unit_number: "53-7" }],
    } });
    expect(await billUnitSubject(rec.client, ORG, "fp-unit-2")).toEqual({ kind: "trailer", key: "281474976720002", name: "53-7" });
  });

  it("null when the unit is not linked, or its truck has no Samsara id — the case falls back to the bill", async () => {
    const unlinked = createSupabaseRecorder({ tables: { fleetpal_units: [{ vehicle_id: null, trailer_id: null }] } });
    expect(await billUnitSubject(unlinked.client, ORG, "fp-unit-3")).toBeNull();
    const noSamsara = createSupabaseRecorder({ tables: { fleetpal_units: [{ vehicle_id: "veh-2", trailer_id: null }], vehicles: [{ samsara_vehicle_id: null, unit_number: "T-9" }] } });
    expect(await billUnitSubject(noSamsara.client, ORG, "fp-unit-4")).toBeNull();
  });
});

describe("a run's own completed actions (ops, for RW-B4)", () => {
  it("reads only this run's succeeded actions through the one capability, on the one org", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_actions: [{ step_key: "hand_off" }, { step_key: "hand_off" }] } });
    expect(await readRunSucceededSteps(rec.client, ORG, "run-1", "followups.open_case")).toEqual(["hand_off"]);
    expect(rec.queries[0]!.filters()).toEqual(expect.arrayContaining([
      { col: "run_id", val: "run-1" }, { col: "capability_key", val: "followups.open_case" }, { col: "status", val: "succeeded" },
    ]));
    expectOrgScoped(rec, ORG);
  });
});
