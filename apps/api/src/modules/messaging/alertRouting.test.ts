import { describe, expect, it, vi } from "vitest";
import { escalationRelations, followUpAlertAudience } from "@silvicom/shared";
import { testEnv } from "../../testing/testEnv.js";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { sendAlerts } from "./alertRouting.js";

/**
 * The sender with a per-event audience (OPERATIONS-ORCHESTRATOR-PLAN D-ORC41): `follow_up_urgent` reaches the
 * people of the desk that lists the case, its fallback is that desk's managers, and the shop's people are not
 * told about a safety case. The shared resolver's own rules are packages/shared's alertRouting.test.ts.
 */
const ORG = "00000000-0000-4000-8000-0000000000aa";
const MEMBERS = [
  { user_id: "fm", role: "fleet_manager" },
  { user_id: "sm", role: "safety_manager" },
  { user_id: "tech", role: "technician" },
  { user_id: "ad", role: "admin" },
  { user_id: "disp", role: "dispatcher" },
].map((m) => ({ ...m, email: `${m.user_id}@example.test`, full_name: m.user_id, suspended_at: null }));
const members = MEMBERS.map((m) => ({ userId: m.user_id, role: m.role as never }));

function send(category: "safety" | "maintenance" | "route", severity: "normal" | "urgent", toRole: "safety_manager" | "dispatcher" | "fleet_manager", options: { textFallback?: true } = {}) {
  const rec = createSupabaseRecorder({
    tables: { org_section_access: [], user_section_access: [], org_role_surface_access: [], user_surface_access: [], notification_routes: [], driver_app_features: [] },
    rpc: (fn, args) => (fn === "org_member_directory" ? MEMBERS : fn === "emit_notification" ? `n-${(args as { p_user: string }).p_user}` : null),
  });
  const run = sendAlerts(
    rec.client,
    testEnv(),
    ORG,
    "follow_up_urgent",
    [
      {
        dedupeKey: "follow_up:c1:rung:1", line: "x", severity: "critical", entityType: "follow_up", entityId: "c1",
        relations: escalationRelations(toRole, severity, members), audience: followUpAlertAudience(category, severity),
      },
    ],
    { zone: "America/Chicago", now: new Date("2026-12-03T12:00:00Z") },
    options,
  );
  const bells = () => rec.rpcs().filter((c) => c.fn === "emit_notification").map((c) => (c.args as { p_user: string }).p_user).sort();
  const emails = () => rec.rpcs().filter((c) => c.fn === "queue_notification_delivery" && (c.args as { p_channel: string }).p_channel === "email").map((c) => (c.args as { p_user: string }).p_user).sort();
  return { rec, run, bells, emails };
}

describe("sendAlerts — a follow-up's alert reaches the desk that lists the case (D-ORC41)", () => {
  it("a rung on a safety case rings the safety manager it names — the shop's audience dropped them before 2026-12-03", async () => {
    const s = send("safety", "normal", "safety_manager");
    expect(await s.run).toMatchObject({ bells: 1, fellBack: 0 });
    expect(s.bells()).toEqual(["sm"]);
    expectOrgScoped(s.rec, ORG);
  });

  it("an urgent shop case rings the rung's role and the WHOLE on-call list, safety managers included", async () => {
    const s = send("maintenance", "urgent", "fleet_manager");
    await s.run;
    expect(s.bells()).toEqual(["ad", "fm", "sm"]);
  });

  it("a rung nobody can receive falls back to the managers of the case's desk, never of another desk", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // A dispatcher cannot view safety, so the rung reaches nobody; who manages safety is told instead — the
    // admin, the fleet manager and the safety manager, and neither the technician nor the dispatcher.
    const s = send("safety", "normal", "dispatcher");
    expect(await s.run).toMatchObject({ fellBack: 1 });
    expect(s.bells()).toEqual(["ad", "fm", "sm"]);
    warn.mockRestore();
  });
});

describe("sendAlerts — a text that cannot leave is never silent (Q-ORC21)", () => {
  it("tells the on-call people it would text, who have no confirmed number, by push and email instead, and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = send("maintenance", "urgent", "fleet_manager", { textFallback: true });
    // The on-call relation's default route is bell + text; nobody here has a confirmed number.
    expect(await s.run).toMatchObject({ texts: 0, textsAsked: 2, textsUnreachable: 2 });
    expect(s.bells()).toEqual(["ad", "fm", "sm"]);
    expect(s.emails()).toEqual(["ad", "sm"]);
    expect(warn.mock.calls.some((c) => String(c[0]).includes("no confirmed number"))).toBe(true);
    expectOrgScoped(s.rec, ORG);
    warn.mockRestore();
  });

  it("without the fallback the sender still counts who it could not text, and sends them nothing extra", async () => {
    const s = send("maintenance", "urgent", "fleet_manager");
    expect(await s.run).toMatchObject({ textsAsked: 2, textsUnreachable: 2 });
    expect(s.emails()).toEqual([]);
  });
});
