import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpsMode } from "@silvicom/shared";
import { createSupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { testEnv } from "../../../testing/testEnv.js";
import type { OpsStore } from "../../../modules/ops/index.js";
import { idlingStepKind, ownRecord, withRealSends } from "./world.js";

// D-ORC45 (built in ORC-I1): the worker's facts stop following IDLE-TEXTS' switch once the org is handed over.
// Before, Watch judges every driver's consent as agreed (`watchFacts`) — right for a shadow that sends nothing,
// wrong for a worker that may act. Samsara's live reads are faked at the edge, as in idleTexts.test.ts.
vi.mock("../../../modules/samsara/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../modules/samsara/index.js")>()),
  readVehicleNow: vi.fn(async () => null),
  readIdleLiveStats: vi.fn(async () => new Map([["s1", { ambient: { value: 12_800, time: new Date("2026-12-01T17:59:00Z").toISOString() }, auxInputs: [] }]])),
  readSamsaraAddresses: vi.fn(async () => []),
}));

const { idlingWorldReader } = await import("./world.js");
const { __resetHandoverMemory } = await import("../../idleTextsHandover.js");
const { __resetYardCache } = await import("../../idleTextsFacts.js");

const ORG = "org-1";
const NOW = new Date("2026-12-01T18:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const ELGIN = { lat: 40, lng: -100 };

function db(idleTexts: unknown[] = []) {
  return createSupabaseRecorder({
    tables: {
      idle_text_settings: [{ mode: "watch" }],
      idle_episodes: [{ id: "ep-1", vehicle_id: "v1", idle_since: ago(25), started_lat: ELGIN.lat, started_lng: ELGIN.lng, samsara_incident_url: null, last_checked_at: ago(1) }],
      vehicle_positions: [{ vehicle_id: "v1", ...ELGIN, heading_degrees: 0, speed_mph: 0, is_ecu_speed: true, formatted_location: "1 Example Rd, Testville, 60123", sampled_at: ago(0.2), received_at: ago(0.2), engine_state: "Idle", engine_state_at: ago(25) }],
      idle_texts: idleTexts as never,
      vehicles: [{ id: "v1", unit_number: "816", samsara_vehicle_id: "s1", has_apu: false }],
      loads: [],
      driver_hos_clocks: [{ samsara_driver_id: "d1", samsara_vehicle_id: "s1", duty_status: "onDuty", fetched_at: ago(3) }],
      drivers: [{ id: "drv-1", phone: "(708) 555-0123", samsara_driver_id: "d1" }],
      // The driver never agreed to texts.
      driver_text_numbers: [],
      driver_message_optouts: [],
      samsara_warnings: [],
      organizations: [{ name: "Silvicom", dot_number: null, address_line1: null, city: null, state: null, postal_code: null }],
    },
  });
}

const store = (playbookMode: OpsMode | null) =>
  ({
    readSwitches: async () => ({ globalDisabled: false, playbookMode, orgCap: null, pilotVehicleIds: [], holdoutVehicleIds: [], pilotAll: true, limits: null }),
    countSteps: async () => 0,
    recentActs: async () => [],
  }) as unknown as OpsStore;

describe("the idling world's consent once handed over (D-ORC45)", () => {
  beforeEach(() => {
    __resetHandoverMemory();
    __resetYardCache();
  });

  it("in the shadow (worker watching, IDLE-TEXTS in Watch) consent is judged agreed, as IDLE-TEXTS' Watch does", async () => {
    const world = await idlingWorldReader(db().client, testEnv(), store("watch"))(ORG, NOW);
    expect(world.episodes.get("ep-1")!.gate.driver?.consent).toBe("agreed");
  });

  it("handed over, consent is judged as it is, whatever IDLE-TEXTS' retired switch says", async () => {
    const world = await idlingWorldReader(db().client, testEnv(), store("act"))(ORG, NOW);
    expect(world.mode).toBe("on");
    expect(world.episodes.get("ep-1")!.gate.driver?.consent).toBe("none");
  });
});

describe("the playbook's own record counts the worker's messages (ORC-I1)", () => {
  it("a worker message of a kind spaces the next text and counts against the driver's day, as the rule's does", () => {
    const act = (stepKey: string, at: string) => ({ runId: "r", sourceId: "ep-1", stepKey, driverId: "d1", at });
    const own = ownRecord([act("first", "2026-12-04T10:00:00Z"), act("w_notify_driver_second", "2026-12-04T10:40:00Z"), act("w_notify_driver", "2026-12-04T10:50:00Z"), act("verify", "2026-12-04T10:55:00Z")]);
    expect(own.byStop.get("ep-1")).toEqual([{ kind: "first", at: "2026-12-04T10:00:00Z" }, { kind: "second", at: "2026-12-04T10:40:00Z" }]);
    expect(own.byDriver.get("d1")).toHaveLength(2);
    expect(idlingStepKind("w_notify_driver_evening")).toBe("evening");
    expect(idlingStepKind("w_notify_driver_other")).toBeNull();
  });
});

describe("IDLE-TEXTS' real sends count in the worker's record; its would-texts do not (quality audit 2026-12-04, P)", () => {
  beforeEach(() => {
    __resetHandoverMemory();
    __resetYardCache();
  });

  it("a text IDLE-TEXTS sent on this stop spaces the worker's next one and counts against the driver's day", async () => {
    const sent = { episode_id: "ep-1", driver_id: "drv-1", kind: "first", decided_at: ago(6), mode: "sent" };
    const world = await idlingWorldReader(db([sent]).client, testEnv(), store("watch"))(ORG, NOW);
    const gate = world.episodes.get("ep-1")!.gate;
    expect(gate.episode.textsSent).toEqual([{ kind: "first", at: ago(6) }]);
    expect(gate.driver?.idleTextsToday).toEqual([ago(6)]);
  });

  it("merges by stop and by driver, in time order, and drops would-texts and failed sends", () => {
    const own = ownRecord([{ runId: "r", sourceId: "ep-1", stepKey: "w_notify_driver_second", driverId: "d1", at: "2026-12-04T10:40:00Z" }]);
    const texts = new Map([["ep-1", [
      { kind: "first" as const, at: "2026-12-04T10:00:00Z", mode: "sent" },
      { kind: "evening" as const, at: "2026-12-04T10:05:00Z", mode: "watch" },
      { kind: "evening" as const, at: "2026-12-04T10:06:00Z", mode: "failed" },
    ]]]);
    const merged = withRealSends(own, texts, new Map([["d1", ["2026-12-04T10:00:00Z"]]]));
    expect(merged.byStop.get("ep-1")).toEqual([{ kind: "first", at: "2026-12-04T10:00:00Z" }, { kind: "second", at: "2026-12-04T10:40:00Z" }]);
    expect(merged.byDriver.get("d1")).toEqual(["2026-12-04T10:00:00Z", "2026-12-04T10:40:00Z"]);
  });
});
