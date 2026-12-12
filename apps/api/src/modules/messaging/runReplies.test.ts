import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";
import { readRunTextReply } from "./runReplies.js";

// RW-R5 slice 2 (D-RW85): a run's own text and the driver's first answer to it. Fixtures invented.
const ORG = "00000000-0000-4000-8000-0000000000b1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const TEMPLATE = "maintenance.repairs.checkback";
const out = (id: string, o: Record<string, unknown> = {}) => ({ id, org_id: ORG, run_id: "run-1", direction: "outbound", template_key: TEMPLATE, occurred_at: "2026-12-10T16:00:00.000Z", in_reply_to: null, body: "q", ...o });
const reply = (id: string, to: string, at: string, body: string, o: Record<string, unknown> = {}) => ({ id, org_id: ORG, run_id: null, direction: "inbound", template_key: null, occurred_at: at, in_reply_to: to, body, ...o });

describe("readRunTextReply", () => {
  it("the run's text and the FIRST answer to it; other runs', templates' and orgs' rows never count", async () => {
    const rec = createSupabaseRecorder({ tables: {
      communications: postgrestFixture([
        out("c-app", { occurred_at: "2026-12-10T16:00:01.000Z" }),
        out("c-sms"),
        out("c-other-run", { run_id: "run-2" }),
        out("c-other-template", { template_key: "maintenance.repairs.update" }),
        reply("r-2", "c-sms", "2026-12-10T17:00:00.000Z", "actually no"),
        reply("r-1", "c-sms", "2026-12-10T16:30:00.000Z", "YES"),
        reply("r-x", "c-other-run", "2026-12-10T16:10:00.000Z", "NO"),
        reply("r-theirs", "c-sms", "2026-12-10T16:05:00.000Z", "NO", { org_id: OTHER }),
      ]),
      communication_events: postgrestFixture([]),
    } });
    expect(await readRunTextReply(rec.client, ORG, "run-1", TEMPLATE)).toEqual({ sentAt: "2026-12-10T16:00:00.000Z", reply: { body: "YES", at: "2026-12-10T16:30:00.000Z" } });
    expectOrgScoped(rec, ORG);
  });

  it("nothing sent is null; a FAILED send was not asked, so it is not sent", async () => {
    const none = createSupabaseRecorder({ tables: { communications: postgrestFixture([]), communication_events: postgrestFixture([]) } });
    expect(await readRunTextReply(none.client, ORG, "run-1", TEMPLATE)).toEqual({ sentAt: null, reply: null });
    const failed = createSupabaseRecorder({ tables: {
      communications: postgrestFixture([out("c-sms")]),
      communication_events: postgrestFixture([{ org_id: ORG, communication_id: "c-sms", kind: "failed" }]),
    } });
    expect(await readRunTextReply(failed.client, ORG, "run-1", TEMPLATE)).toEqual({ sentAt: null, reply: null });
  });

  it("sent with no answer yet: the time it went, and no reply", async () => {
    const rec = createSupabaseRecorder({ tables: { communications: postgrestFixture([out("c-sms")]), communication_events: postgrestFixture([{ org_id: ORG, communication_id: "c-sms", kind: "delivered" }]) } });
    expect(await readRunTextReply(rec.client, ORG, "run-1", TEMPLATE)).toEqual({ sentAt: "2026-12-10T16:00:00.000Z", reply: null });
  });
});
