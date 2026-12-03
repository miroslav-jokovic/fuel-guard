import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { driverAppLive, messageReadState } from "./communicationsReach.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const D_LIVE = "22222222-2222-4222-8222-222222222222";
const D_STALE = "22222222-2222-4222-8222-222222222223";
const D_NO_LOGIN = "22222222-2222-4222-8222-222222222224";
const D_ELSEWHERE = "22222222-2222-4222-8222-222222222225";
const U_LIVE = "33333333-3333-4333-8333-333333333333";
const U_STALE = "33333333-3333-4333-8333-333333333334";
const NOW = new Date("2026-12-03T15:00:00Z");

describe("driverAppLive — one rule, one home (ORC-M4, for lane P)", () => {
  it("a driver whose app checked in within seven days is live; a week's silence, no login, or another carrier's driver is not", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        drivers: [{ id: D_LIVE, user_id: U_LIVE }, { id: D_STALE, user_id: U_STALE }, { id: D_NO_LOGIN, user_id: null }],
        device_push_tokens: [
          { user_id: U_LIVE, last_seen_at: "2026-11-26T15:00:00Z" }, // exactly seven days: still live
          { user_id: U_STALE, last_seen_at: "2026-11-26T14:59:00Z" },
        ],
      },
    });
    const live = await driverAppLive(rec.client, ORG, [D_LIVE, D_STALE, D_NO_LOGIN, D_ELSEWHERE], NOW);
    expect([...live]).toEqual([[D_LIVE, true], [D_STALE, false], [D_NO_LOGIN, false], [D_ELSEWHERE, false]]);
    expectOrgScoped(rec, ORG);
  });
});

describe("messageReadState — the unread → SMS read, from the driver's read marker (ORC-M4, for lane P)", () => {
  const M_READ = "55555555-5555-4555-8555-555555555551";
  const M_UNREAD = "55555555-5555-4555-8555-555555555552";
  const M_NEVER = "55555555-5555-4555-8555-555555555553";

  it("read once the driver's marker in the thread passes the message; unread before; a message never posted is absent, not unread", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        messages: [
          { id: M_READ, thread_id: "t1", created_at: "2026-12-03T14:00:00Z" },
          { id: M_UNREAD, thread_id: "t2", created_at: "2026-12-03T14:30:00Z" },
        ],
        thread_participants: [
          { thread_id: "t1", last_read_at: "2026-12-03T14:05:00Z" },
          { thread_id: "t2", last_read_at: "2026-12-03T14:10:00Z" },
        ],
      },
    });
    const state = await messageReadState(rec.client, ORG, [M_READ, M_UNREAD, M_NEVER]);
    expect(state.get(M_READ)).toEqual({ postedAt: "2026-12-03T14:00:00Z", read: true, readAt: "2026-12-03T14:05:00Z" });
    expect(state.get(M_UNREAD)).toEqual({ postedAt: "2026-12-03T14:30:00Z", read: false, readAt: null });
    expect(state.has(M_NEVER)).toBe(false);
    expectOrgScoped(rec, ORG);
    // Only the DRIVER's marker counts: an office member reading the thread is not the driver reading it.
    const markerRead = rec.queries.find((q) => q.table === "thread_participants")!;
    expect(markerRead.filters()).toEqual(expect.arrayContaining([expect.objectContaining({ col: "role", val: "driver" })]));
  });
});
