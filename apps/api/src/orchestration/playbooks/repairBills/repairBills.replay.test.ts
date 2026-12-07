import { describe, expect, it } from "vitest";
import { EXCLUSION_REASONS, loadFixtures, loadManifest } from "./replay/corpus.js";

// RW-B0 (REPAIR-WORKER-PLAN D-RW6): the repair-bills replay corpus, exported from FleetPal's own outside invoices
// (`replay/exportCorpus.ts`). Until the bill reader exists (RW-B1) there is nothing to replay the bills THROUGH, so
// this holds the corpus itself to what the reader's and matcher's scores will need: every fixture parses, the
// manifest accounts for every invoice in scope, and each answer carries the fields RW-B1 and RW-B2 score. RW-B1 adds
// the per-field read score over recordings; RW-B2 the match score.
const fixtures = loadFixtures();
const manifest = loadManifest();

describe("the repair-bills replay corpus (RW-B0)", () => {
  it("holds every fixture the manifest counts, each parsed and named for its file", () => {
    expect(fixtures.length).toBe(manifest.fixtures);
    expect(fixtures.length).toBeGreaterThan(0);
    for (const { file, fixture } of fixtures) expect(file).toBe(`${fixture.name}.json`);
  });

  it("accounts for every invoice in scope: a fixture or an exclusion with its reason", () => {
    const excluded = Object.values(manifest.excluded).reduce((a, b) => a + (b ?? 0), 0);
    expect(manifest.fixtures + excluded).toBe(manifest.invoices);
    for (const reason of Object.keys(manifest.excluded)) expect(EXCLUSION_REASONS).toContain(reason);
  });

  it("gives every bill at least one readable file with a distinct local name", () => {
    const names = fixtures.flatMap(({ fixture }) => fixture.input.files.map((f) => f.file));
    expect(new Set(names).size).toBe(names.length);
  });

  it("dates every answer on or after the corpus's first day", () => {
    for (const { fixture } of fixtures) expect(fixture.answer.invoice_date >= manifest.since).toBe(true);
  });
});
