import { describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { testEnv } from "../../testing/testEnv.js";

/**
 * The drain of training texts held for texting hours (0764, owner 2026-12-10): when the window opens the line
 * is asked again with every gate, the link is minted then (never stored), a still-shut window waits again,
 * any other refusal is kept for the office, and a cancelled link is never texted.
 */

const audit = vi.hoisted(() => ({ writeAudit: vi.fn(async () => true) }));
vi.mock("../../lib/audit.js", () => audit);
const { drainHeldTrainingTexts } = await import("./heldTexts.js");

const ORG = "33333333-3333-4333-8333-333333333333";
const ASSIGNMENT = "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";
const HELD = "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2";
const NOW = new Date("2026-12-10T19:01:00Z");
const env = testEnv({ WEB_APP_URL: "https://360.example.test" });

function seed(assignment: Record<string, unknown>): SupabaseRecorder {
  return createSupabaseRecorder({
    tables: {
      organizations: [{ id: ORG, name: "Silvicom Inc" }],
      training_held_texts: (q: RecordedQuery) =>
        q.write ? [{ id: HELD }] : [{ id: HELD, assignment_id: ASSIGNMENT, not_before: "2026-12-10T19:00:00Z", settled_at: null, outcome: null, detail: null, created_at: "x" }],
      training_assignments: (q: RecordedQuery) =>
        q.write ? [{ id: ASSIGNMENT }] : [{ id: ASSIGNMENT, driver_id: null, recipient_phone: "+13125550188", revoked_at: null, completed_at: null, ...assignment }],
    },
  });
}

function lineSaying(answer: { ok: boolean; detail: string | null; opensAt?: string }, state: "agreed" | "stopped" | "none" = "agreed") {
  const texts: string[] = [];
  return {
    texts,
    line: {
      available: () => true,
      state: async () => state,
      send: async (_a: unknown, _e: unknown, _o: string, _p: string, body: string) => {
        if (answer.ok) texts.push(body);
        return answer;
      },
    },
  };
}

const heldWrites = (rec: SupabaseRecorder) => rec.forTable("training_held_texts").filter((q) => q.write).map((q) => q.write!.payload as Record<string, unknown>);

describe("held training texts, when the window opens", () => {
  it("claims the row, mints a fresh link, texts it, and records the send", async () => {
    const rec = seed({});
    const { line, texts } = lineSaying({ ok: true, detail: null });
    const r = await drainHeldTrainingTexts(rec.client, env, line, NOW);
    expect(r).toEqual({ sent: 1, refused: 0, cancelled: 0, waiting: 0 });
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatch(/https:\/\/360\.example\.test\/t\/[A-Za-z0-9_-]{24}/);
    const rotated = rec.writtenRows("training_assignments").find((w) => "token_hash" in w)!;
    expect(String(rotated.token_hash)).toMatch(/^[0-9a-f]{64}$/);
    expect(rec.writtenRows("training_assignments").some((w) => w.last_sent_via === "sms")).toBe(true);
    // The claim is the first write, and only an open row can be claimed.
    expect(heldWrites(rec)[0]).toMatchObject({ outcome: "sent" });
    expect(rec.forTable("training_held_texts").find((q) => q.write)!.ops.some((o) => o.method === "is" && o.args[0] === "settled_at")).toBe(true);
    expectOrgScoped(rec, ORG, { exempt: ["organizations"] });
  });

  it("waits again, at the line's new opening, when the window is still shut where the truck is now", async () => {
    const rec = seed({});
    const { line, texts } = lineSaying({ ok: false, detail: "Not texted: hours.", opensAt: "2026-12-10T20:00:00.000Z" });
    const r = await drainHeldTrainingTexts(rec.client, env, line, NOW);
    expect(r.waiting).toBe(1);
    expect(texts).toEqual([]);
    expect(heldWrites(rec).at(-1)).toEqual({ settled_at: null, outcome: null, not_before: "2026-12-10T20:00:00.000Z" });
  });

  it("keeps the reason for the office when the person said STOP since", async () => {
    const rec = seed({});
    const { line, texts } = lineSaying({ ok: true, detail: null }, "stopped");
    const r = await drainHeldTrainingTexts(rec.client, env, line, NOW);
    expect(r.refused).toBe(1);
    expect(texts).toEqual([]);
    expect(heldWrites(rec).at(-1)).toMatchObject({ outcome: "refused", detail: expect.stringMatching(/STOP/) });
  });

  it("never texts a cancelled link or a finished course", async () => {
    for (const over of [{ revoked_at: "2026-12-10T18:00:00Z" }, { completed_at: "2026-12-10T18:00:00Z" }]) {
      const rec = seed(over);
      const { line, texts } = lineSaying({ ok: true, detail: null });
      const r = await drainHeldTrainingTexts(rec.client, env, line, NOW);
      expect(r.cancelled).toBe(1);
      expect(texts).toEqual([]);
      expect(rec.writtenRows("training_assignments")).toEqual([]);
    }
  });

  it("leaves every held row untouched while texting drivers is not set up on this server", async () => {
    const rec = seed({});
    const { line } = lineSaying({ ok: true, detail: null });
    const r = await drainHeldTrainingTexts(rec.client, env, { ...line, available: () => false }, NOW);
    expect(r).toEqual({ sent: 0, refused: 0, cancelled: 0, waiting: 0 });
    expect(rec.writes()).toEqual([]);
  });
});
