import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { officeTrainingGaps } from "./officeTraining.js";

const NOW = new Date("2026-12-03T15:00:00Z");
const row = (training_type: string, issued_at: string) => ({ kind: "hazmat_training", qualifier: null, training_type, issued_at, expires_at: null });

describe("officeTrainingGaps (Q-LW6 (b))", () => {
  it("reads the person's own current training and the carrier's security plan, org-scoped", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        certifications: (q) => q.filters().some((f) => f.col === "subject_type" && f.val === "user")
          ? [row("general_awareness", "2025-01-01"), row("function_specific", "2025-01-01"), row("safety", "2022-01-01")]
          : [],
      },
    });
    expect(await officeTrainingGaps(rec.client, "org-1", "user-1", NOW)).toEqual(["safety", "security_awareness"]);
    expectOrgScoped(rec, "org-1");
  });

  it("asks for in-depth security when the carrier holds a security plan", async () => {
    const all = ["general_awareness", "function_specific", "safety", "security_awareness"].map((t) => row(t, "2025-06-01"));
    const rec = createSupabaseRecorder({
      tables: { certifications: (q) => q.filters().some((f) => f.col === "subject_type" && f.val === "user") ? all : [{ kind: "security_plan" }] },
    });
    expect(await officeTrainingGaps(rec.client, "org-1", "user-1", NOW)).toEqual(["in_depth_security"]);
  });
});
