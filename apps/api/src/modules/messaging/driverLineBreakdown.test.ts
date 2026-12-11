import { describe, expect, it } from "vitest";
import { loadEnv } from "../../env.js";
import { createSupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { handleDriverLineInboundSms } from "./driverLine.js";

/**
 * D-RW83 slice 2: the driver line hands a `BREAKDOWN` text on to its case, as it hands a STOP to its case. What it can
 * get wrong: hand on a text that only mentions a breakdown, or hand on a text the ledger did not record. Invented ids.
 */
const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-11T15:30:00Z");
const env = loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv);

const world = (recorded: string | null = "comm-1") => createSupabaseRecorder({
  tables: { driver_text_numbers: [{ org_id: ORG }], drivers: [{ id: DRIVER, phone: "312-555-0100" }], communications: [] },
  rpc: { record_communication: recorded, record_communication_event: "ev" },
});

describe("handleDriverLineInboundSms — a BREAKDOWN text (D-RW83 slice 2)", () => {
  it("a text whose first word is BREAKDOWN is handed on with the ledger row it became", async () => {
    const rec = world();
    const r = await handleDriverLineInboundSms(rec.client, env, "+13125550100", "Breakdown! truck wont start", NOW, "in-1");
    expect(r.breakdowns).toEqual([{ orgId: ORG, driverId: DRIVER, communicationId: "comm-1" }]);
    expect(r.stopped).toBe(0);
  });

  it("a text that only mentions it is recorded but not handed on; nothing recorded means nothing handed on", async () => {
    const rec = world();
    const r = await handleDriverLineInboundSms(rec.client, env, "+13125550100", "my truck broke down, breakdown on I-80", NOW, "in-2");
    expect(r.breakdowns).toEqual([]);
    expect(rec.rpcs().filter((c) => c.fn === "record_communication")).toHaveLength(1);

    const failed = world(null);
    expect((await handleDriverLineInboundSms(failed.client, env, "+13125550100", "BREAKDOWN", NOW, "in-3")).breakdowns).toEqual([]);
  });
});
