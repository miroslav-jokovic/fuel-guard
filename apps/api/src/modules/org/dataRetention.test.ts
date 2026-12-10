import { describe, it, expect } from "vitest";
import { APPLICATION_CAPTURE_KEEP_DAYS } from "@silvicom/shared";
import {
  KEEP_UP_BUDGET_MS,
  runDataRetention,
  RETENTION_RULES,
  RETENTION_FORBIDDEN,
  type RetentionRule,
} from "./dataRetention.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../testing/supabaseRecorder.js";

/**
 * Migrated off the local `makeAdmin` Proxy (audit 2026-08-09, Stage 2.5). Retention DELETES rows, and
 * the only thing that keeps a run inside its own tenant is `.eq("org_id", orgId)` on both the select
 * and the delete of every org-scoped rule — the filter the old fake threw away. A dropped filter here
 * is not a wrong number in a report, it is another fleet's telematics history gone. The recorder
 * reproduces the old capture (which statements ran, which ids they named) from the recorded chain.
 */
const ORG = "org1";
const oldIso = new Date(Date.now() - 500 * 86_400_000).toISOString();

/** Delete statements issued against `table` (the old fake's `deletes[table]` counter). */
const deleteStatements = (rec: SupabaseRecorder, table: string) =>
  rec.forTable(table).filter((q) => q.write?.method === "delete");
/** Ids named in `.in("id", […])` across those deletes (the old fake's `deletedIds[table]`). */
const deletedIds = (rec: SupabaseRecorder, table: string) =>
  deleteStatements(rec, table).flatMap((q) => (q.filters().find((f) => f.col === "id")?.val ?? []) as string[]);

describe("retention policy (the config itself)", () => {
  /**
   * The books and the McLeod staging they are projected from (2026-10-05, finance inventory). A month
   * close, the income statement and the fuel tie-out are claims about these rows; a time-based prune
   * would leave a closed month citing figures nobody can produce. Measured on production the same day:
   * ~134 MB across all of them after a backfill to 2024-01-01, so nothing argues for pruning. How long
   * the law requires them kept is the carrier's accountant's question; never deleting by rule cannot be
   * shorter than any answer.
   */
  it("never prunes the books or the McLeod staging they are projected from", () => {
    const listed = new Set(RETENTION_RULES.map((r) => r.table));
    for (const t of [
      "financial_entries",
      "finance_month_closes",
      "mcleod_settlements",
      "mcleod_ap_vouchers",
      "mcleod_deductions",
      "mcleod_billing",
      "mcleod_office_lines",
      "mcleod_movements",
      "mcleod_gl_accounts",
      "mcleod_gl_days",
      "mcleod_gl_key_lines",
      "mcleod_gl_totals",
    ]) {
      expect(RETENTION_FORBIDDEN).toContain(t);
      expect(listed.has(t)).toBe(false);
    }
  });

  it("never lists a forbidden table (audit ledger, business records, identity)", () => {
    const listed = new Set(RETENTION_RULES.map((r) => r.table));
    expect(RETENTION_FORBIDDEN).toContain("efs_card_mutations");
    // The §391.51 file and everything that dates it — the binder exists to reproduce this material
    // years later (§390.32(d)), so a retention rule must never be able to reach it (D-BD12).
    for (const t of ["certifications", "qualification_records", "documents", "driver_employment_history", "driver_authorizations", "psp_requests", "esign_consents"]) {
      expect(RETENTION_FORBIDDEN).toContain(t);
    }
    for (const t of RETENTION_FORBIDDEN) expect(listed.has(t)).toBe(false);
  });

  /**
   * L3 (DATA-LIFECYCLE-PLAN). `scoring_attempts` was 12.1 GB/year — the single largest line in the
   * 2026-09-21 growth audit, larger than `audit_logs` — with no rule at all, in a policy whose first
   * principle is that derived and reproducible data is pruned.
   *
   * The number is DERIVED and that derivation is what this test protects. `scoringHealth()` clamps
   * its own window to `Math.min(Math.max(trunc(windowDays), 1), 30)` days, so 30 is the hard floor
   * below which the health page starts reading a window the data no longer covers — and it would do
   * it silently, showing a healthy-looking zero rather than an error. Anybody tightening this window
   * to recover more space has to come past this assertion and lower the reader's clamp with it.
   */
  it("keeps scoring_attempts longer than the widest window scoringHealth can ask for", () => {
    const rule = RETENTION_RULES.find((r) => r.table === "scoring_attempts");
    expect(rule, "scoring_attempts must carry a retention rule (L3)").toBeDefined();
    // The clamp in scoringHealth.ts. Restated here as a number because importing the module would
    // pull the whole anomalies read path into a config test; if that clamp moves, this must too.
    const SCORING_HEALTH_MAX_WINDOW_DAYS = 30;
    expect(rule!.keepDays).toBeGreaterThan(SCORING_HEALTH_MAX_WINDOW_DAYS);
    expect(rule!.timeColumn).toBe("started_at"); // the indexed column (idx_scoring_attempts_org_started)
  });

  /**
   * AW6: Part 1's selfie screen tells the driver the photo is deleted `APPLICATION_CAPTURE_KEEP_DAYS`
   * after it is taken. `check-table-lifecycle.mjs` reads `keepDays` as a literal, so the rule cannot
   * import the constant; this is what keeps the sentence a driver reads equal to what the pruner does.
   */
  it("keeps staged captures for as long as the applicant is told", () => {
    const rule = RETENTION_RULES.find((r) => r.table === "application_captures");
    expect(rule?.keepDays).toBe(APPLICATION_CAPTURE_KEEP_DAYS);
  });

  /**
   * The hazmat evidence table, pinned 2026-09-07 (SCANNER-UPGRADE-PLAN.md §6 Q1, owner ruling).
   *
   * Asserted on its own rather than folded into the list above, because what makes it worth a test
   * is the state it was found in: `hazmat_documents` was on NEITHER list — no retention rule reached
   * it and nothing stopped one being written. Immutability (0092's RLS) is a different axis; the
   * retention runner is the service role and bypasses RLS entirely, which is exactly why this
   * constant is the only thing standing between an evidence row and a prune.
   *
   * The pairing with `hazmat_runs` is the point: a run's verdict cites the document row, and the row
   * is the only index to the bytes in the `hazmat` bucket. Prune it and the nightly storage
   * reconciler deletes the image 24 hours later as an orphan, so the compliance history would cite
   * an image nobody can produce.
   */
  it("cannot prune the hazmat BOL images a verdict was reached from", () => {
    const listed = new Set(RETENTION_RULES.map((r) => r.table));
    expect(RETENTION_FORBIDDEN).toContain("hazmat_documents");
    expect(listed.has("hazmat_documents")).toBe(false);
  });

  /**
   * Q11 (DATA-LIFECYCLE-PLAN, 0432): the inbox is pruned, the dedupe ledger never is. Asserted as a
   * pair because each half is only safe given the other.
   */
  it("prunes the notification inbox and cannot reach the dedupe ledger that makes that safe", () => {
    const inbox = RETENTION_RULES.find((r) => r.table === "notification_events");
    expect(inbox?.keepDays).toBe(90);
    expect(inbox?.orgScoped).toBe(true);
    expect(RETENTION_FORBIDDEN).toContain("notification_dedupe_keys");
    expect(RETENTION_RULES.some((r) => r.table === "notification_dedupe_keys")).toBe(false);
  });

  /**
   * Q-AI4 (F21 PLAN.md §5, ruled 2026-11-11): the Ask AI cost ledger is pruned at 13 months, and the
   * record of who asked what is not. Asserted as a pair, because the ruling was both halves: (a) the
   * text-free cost rows go after a year-over-year view, (b) the `ai.ask` audit row stays for good.
   */
  it("prunes Ask AI's cost rows after 13 months, keeping last year's same month whole, and never the audit row of the question", () => {
    const usage = RETENTION_RULES.find((r) => r.table === "ai_assistant_usage");
    expect(usage).toMatchObject({ timeColumn: "asked_at", strategy: "id", orgScoped: true });
    // On the 31st, the same month a year ago began 396 days back.
    expect(usage!.keepDays).toBeGreaterThanOrEqual(396);
    expect(usage!.keepDays).toBeLessThanOrEqual(400);
    expect(RETENTION_FORBIDDEN).toContain("audit_logs");
    expect(RETENTION_RULES.some((r) => r.table === "audit_logs")).toBe(false);
  });

  it("keeps raw telematics at least 13 months and only prunes finished jobs", () => {
    for (const r of RETENTION_RULES) {
      if (["idle_events", "hos_duty_segments", "idle_park_sessions", "vehicle_engine_days"].includes(r.table)) {
        expect(r.keepDays).toBeGreaterThanOrEqual(395);
      }
    }
    const jobs = RETENTION_RULES.find((r) => r.table === "jobs")!;
    expect(jobs.onlyWhenIn).toEqual({ column: "status", values: ["done", "failed"] });
  });

  /**
   * A11a — the two rules that make D-APP2's and D-APP10's word "prunable" true.
   *
   * The pair is asserted TOGETHER with the forbidden list, because the whole design rests on the line
   * between them: the half-typed form and the staged photographs go, and the certified answers and
   * the filed documents they become at submit never can.
   */
  it("prunes the applicant's staged data and cannot reach what it becomes", () => {
    const drafts = RETENTION_RULES.find((r) => r.table === "application_drafts");
    const captures = RETENTION_RULES.find((r) => r.table === "application_captures");
    expect(drafts, "D-APP2's prunable claim needs a rule to be true").toBeTruthy();
    expect(captures, "D-APP10's prunable claim needs a rule to be true").toBeTruthy();
    // Org-scoped, because the runner is the service role and bypasses RLS.
    expect(drafts?.orgScoped).toBe(true);
    expect(captures?.orgScoped).toBe(true);

    // ⚠ Measured from the LAST TOUCH. A draft somebody is still filling in is never pruned, because
    // saving moves `updated_at` — the window asks how long the data has sat unused, not how long ago
    // a credential lapsed.
    expect(drafts?.timeColumn).toBe("updated_at");
    expect(captures?.timeColumn).toBe("captured_at");

    // And the other side of the line: what a submitted application turns this data into.
    const listed = new Set(RETENTION_RULES.map((r) => r.table));
    for (const t of ["driver_applications", "documents", "application_invitations"]) {
      expect(RETENTION_FORBIDDEN).toContain(t);
      expect(listed.has(t)).toBe(false);
    }
  });
});

describe("runDataRetention", () => {
  const idRule: RetentionRule = {
    table: "idle_events", timeColumn: "started_at", keepDays: 400,
    strategy: "id", orgScoped: true, why: "test",
  };
  const sliceRule: RetentionRule = {
    table: "weather_cache", timeColumn: "hour_utc", keepDays: 400,
    strategy: "timeSlice", orgScoped: false, why: "test",
  };

  it("id strategy: deletes selected ids in batches until the select drains", async () => {
    const rec = createSupabaseRecorder({
      tables: { idle_events: { pages: [[{ id: "a" }, { id: "b" }], []] } },
    });
    const res = await runDataRetention(rec.client, ORG, [idRule]);
    expect(res.totalDeleted).toBe(2);
    expect(deletedIds(rec, "idle_events")).toEqual(["a", "b"]);
    expect(res.tables[0]).toMatchObject({ table: "idle_events", deleted: 2, capped: false });
    // rule.orgScoped === true → both the id select and the delete must carry the tenant filter.
    expectOrgScoped(rec, ORG);
  });

  /**
   * A delete by id names its ids in the URL (`id=in.(…)`), and Supabase answers a long one with a bare
   * `400 Bad Request` before PostgREST sees it. Measured 2026-10-05 against production: 500 uuids
   * (18,583-byte URL) answered, 700 (25,983) did not. A full 1,000-id batch is ~37 KB, which is why
   * the real fleet's run failed on `scoring_attempts` every day from 2026-09-23, the first day it had
   * rows past 45 days. 8 KB keeps half the measured headroom; the test org never had a full batch, so
   * only a production-sized page reproduces it.
   */
  it("id strategy: a full batch is deleted in requests whose id list fits a URL", async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    }));
    const rec = createSupabaseRecorder({ tables: { idle_events: { pages: [full, []] } } });
    const res = await runDataRetention(rec.client, ORG, [idRule]);
    expect(res.totalDeleted).toBe(1000);
    expect(deletedIds(rec, "idle_events")).toEqual(full.map((r) => r.id));
    for (const q of deleteStatements(rec, "idle_events")) {
      const ids = q.filters().find((f) => f.col === "id")?.val as string[];
      expect(`id=in.(${ids.join(",")})`.length).toBeLessThan(8_000);
    }
    expectOrgScoped(rec, ORG);
  });

  it("id strategy: nothing past the cutoff → zero deletes issued", async () => {
    const rec = createSupabaseRecorder({ tables: { idle_events: { pages: [[]] } } });
    const res = await runDataRetention(rec.client, ORG, [idRule]);
    expect(res.totalDeleted).toBe(0);
    expect(deleteStatements(rec, "idle_events")).toHaveLength(0);
    expectOrgScoped(rec, ORG);
  });

  it("timeSlice strategy: deletes oldest-first slices and stops at the cutoff", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        weather_cache: {
          // 1st oldest probe: ancient row → slice delete; 2nd probe: only a recent row → stop.
          pages: [[{ hour_utc: oldIso }], [{ hour_utc: new Date().toISOString() }]],
          count: 1234, // what `.delete({ count: "exact" })` reports back
        },
      },
    });
    const res = await runDataRetention(rec.client, ORG, [sliceRule]);
    expect(deleteStatements(rec, "weather_cache")).toHaveLength(1);
    expect(res.totalDeleted).toBe(1234);
    // weather_cache is exempt because the RULE says so: `orgScoped: false` — it is the global hourly
    // weather grid, which has no org_id column at all. That the runner honours the flag is the point.
    expectOrgScoped(rec, ORG, { exempt: ["weather_cache"] });
    expect(rec.forTable("weather_cache").every((q) => !q.filters().some((f) => f.col === "org_id"))).toBe(true);
  });

  it("a failing table doesn't stop the others, and the error still fails the run", async () => {
    const failing: RetentionRule = { ...idRule, table: "boom" };
    const rec = createSupabaseRecorder({
      tables: {
        boom: { error: { message: "nope" } }, // its select errors out
        idle_events: { pages: [[{ id: "x" }], []] },
      },
    });
    await expect(runDataRetention(rec.client, ORG, [failing, idRule])).rejects.toThrow("nope");
    expect(deletedIds(rec, "idle_events")).toEqual(["x"]); // the healthy table was still pruned
    expectOrgScoped(rec, ORG);
  });

  /**
   * A failed run goes through `fail_job`, which stores the error and no stats — so before this, the
   * Data & Sync page showed a bare "nope" and nothing of what the run DID delete. On 2026-10-05 the
   * real fleet's run had failed daily since 09-23 and nobody could tell which tables still pruned.
   * The error itself now carries the per-table summary.
   */
  it("a failed run's error says what every table deleted before it failed", async () => {
    const failing: RetentionRule = { ...idRule, table: "boom" };
    const rec = createSupabaseRecorder({
      tables: {
        boom: { error: { message: "nope" } },
        idle_events: { pages: [[{ id: "x" }], []] },
      },
    });
    await expect(runDataRetention(rec.client, ORG, [failing, idRule])).rejects.toThrow(
      "boom select: nope — deleted this run: boom 0 (failed), idle_events 1",
    );
  });

  it("rows a table deleted before its later batch failed are counted, not reported as 0", async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `id-${i}` }));
    let deletes = 0;
    const rec = createSupabaseRecorder({
      tables: {
        // 200-id delete chunks: the first two land, the third is rejected.
        idle_events: (q) => (q.write ? (++deletes > 2 ? { writeError: { message: "timeout" } } : {}) : { data: full }),
      },
    });
    await expect(runDataRetention(rec.client, ORG, [idRule])).rejects.toThrow(
      "idle_events delete: timeout — deleted this run: idle_events 400 (failed)",
    );
  });
});

/**
 * DSW-F0 (DISPATCH-WORKERS-PLAN D-DSW75): a table whose rows must not outlive their window is not held to the
 * 30-batch cap that lets every other backlog converge over days. 31 full batches is one more than the cap.
 */
describe("runDataRetention — a table that must keep up", () => {
  const base: RetentionRule = {
    table: "idle_events",
    timeColumn: "started_at",
    keepDays: 7,
    strategy: "id",
    orgScoped: true,
    why: "test",
  };
  /** `n` full 1,000-id select pages, then an empty one; deletes always land. */
  const backlog = (n: number) => {
    let selects = 0;
    return createSupabaseRecorder({
      tables: {
        idle_events: (q) => {
          if (q.write) return {};
          const page = selects++;
          return { data: page < n ? Array.from({ length: 1000 }, (_, i) => ({ id: `p${page}-${i}` })) : [] };
        },
      },
    });
  };

  it("an ordinary table stops at the cap and says so", async () => {
    const res = await runDataRetention(backlog(31).client, ORG, [base]);
    expect(res.tables[0]).toMatchObject({ deleted: 30_000, capped: true });
  });

  it("a table that must keep up drains past the cap, and is not reported capped", async () => {
    const rec = backlog(31);
    const res = await runDataRetention(rec.client, ORG, [{ ...base, mustKeepUp: true }]);
    expect(res.tables[0]).toMatchObject({ deleted: 31_000, capped: false });
    expectOrgScoped(rec, ORG);
  });

  it("…until its time budget ends, and then it is reported capped", async () => {
    let t = 0;
    // Each reading of the clock moves it a fortieth of the budget. It is read once for the deadline, and then only
    // past the ordinary cap of 30 batches, once per batch: the budget has run out at the 40th of those readings —
    // 30 batches under the cap and 39 past it.
    const clock = () => (t += KEEP_UP_BUDGET_MS / 40);
    const res = await runDataRetention(backlog(100).client, ORG, [{ ...base, mustKeepUp: true }], clock);
    expect(res.tables[0]).toMatchObject({ deleted: 69_000, capped: true });
  });

  it("a last batch that comes back short is the table drained, not capped", async () => {
    let selects = 0;
    const rec = createSupabaseRecorder({
      tables: {
        idle_events: (q) =>
          q.write ? {} : { data: Array.from({ length: selects++ < 29 ? 1000 : 10 }, (_, i) => ({ id: `${selects}-${i}` })) },
      },
    });
    const res = await runDataRetention(rec.client, ORG, [base]);
    expect(res.tables[0]).toMatchObject({ deleted: 29_010, capped: false });
  });
});
