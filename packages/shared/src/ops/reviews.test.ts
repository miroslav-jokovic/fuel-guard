import { describe, expect, it } from "vitest";
import { FOLLOW_UP_CATEGORIES } from "../followUpRules.js";
import { FOLLOW_UP_CATEGORY_SECTION } from "../followUpDesks.js";
import { OPS_FACTS_MAX_BYTES, OPS_REVIEW_SAMPLE, opsReviewSample, opsReviewSection, opsReviewSeed, opsStoredFacts, type OpsReviewCandidate } from "./reviews.js";

const cand = (i: number, over: Partial<OpsReviewCandidate> = {}): OpsReviewCandidate => ({
  runId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  runCreatedAt: "2026-12-02T10:00:00Z",
  stepKey: i % 2 ? "first" : "verify",
  attempt: 1,
  version: 3,
  decision: i % 3 === 0 ? "hold" : "act",
  disputed: false,
  harmFlagged: false,
  ...over,
});
const keys = (xs: readonly { runId: string; stepKey: string }[]) => xs.map((x) => `${x.runId}:${x.stepKey}`);

describe("opsReviewSample — D-ORC31's bounded, seeded sample (ORC-K5)", () => {
  const day = Array.from({ length: 300 }, (_, i) => cand(i));
  const seed = opsReviewSeed("org-1", "idling", "2026-12-02");

  it("the sample is reproducible from its seed, whatever order the candidates arrive in", () => {
    const a = opsReviewSample(day, seed);
    const b = opsReviewSample([...day].reverse(), seed);
    expect(keys(a)).toEqual(keys(b));
    expect(keys(opsReviewSample(day, opsReviewSeed("org-1", "idling", "2026-12-03")))).not.toEqual(keys(a));
  });

  it("draws at most 20 act decisions and 10 holds per version", () => {
    const s = opsReviewSample([...day, ...day.map((c) => ({ ...c, version: 2 }))], seed);
    for (const v of [2, 3]) {
      expect(s.filter((x) => x.version === v && x.decision === "act")).toHaveLength(OPS_REVIEW_SAMPLE.acts);
      expect(s.filter((x) => x.version === v && x.decision === "hold")).toHaveLength(OPS_REVIEW_SAMPLE.holds);
    }
  });

  it("every disputed decision and every flagged send is in, over the cap", () => {
    const flagged = Array.from({ length: 25 }, (_, i) => cand(1000 + i, { decision: "act", harmFlagged: true }));
    const disputed = [cand(2000, { decision: "act", disputed: true })];
    const s = opsReviewSample([...day, ...flagged, ...disputed], seed);
    expect(s.filter((x) => x.why === "harm_flagged")).toHaveLength(25);
    expect(s.filter((x) => x.why === "disputed")).toHaveLength(1);
    expect(s.filter((x) => x.why === "sampled" && x.decision === "act")).toHaveLength(20);
  });

  it("a day with fewer candidates than the cap takes them all", () => {
    expect(opsReviewSample([cand(1), cand(3)], seed)).toHaveLength(2);
  });
});

describe("opsStoredFacts — ≤ 4 KB on the step (D-ORC31)", () => {
  it("stores facts that fit, and the size of facts that do not", () => {
    expect(opsStoredFacts({ open: true, minutes: 22 })).toEqual({ facts: { open: true, minutes: 22 } });
    const big = { blob: "é".repeat(OPS_FACTS_MAX_BYTES) };
    expect(opsStoredFacts(big)).toEqual({ factsOmittedBytes: OPS_FACTS_MAX_BYTES * 2 + 11 });
  });
});

describe("opsReviewSection — lane C's map (D-ORC41)", () => {
  it("every case category has the reviewing section that owns its desk, read from FOLLOW_UP_CATEGORY_SECTION", () => {
    for (const c of FOLLOW_UP_CATEGORIES) expect(opsReviewSection(c)).toBe(FOLLOW_UP_CATEGORY_SECTION[c]);
    // D-ORC92: idling cases are dispatch's, so dispatch's managers review the idling worker.
    expect(opsReviewSection("idling")).toBe("dispatch");
  });
});
