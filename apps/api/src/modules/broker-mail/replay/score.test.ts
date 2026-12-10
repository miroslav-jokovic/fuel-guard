import { describe, expect, it } from "vitest";
import type { BrokerMailRead } from "@silvicom/shared";
import { assertPrivateDir, parseCorpus, pseudonym, serialiseCorpus, stratifiedSample } from "./corpus.js";
import { READ_PASS, scoreRead, summarise, unreadScore } from "./score.js";
import { SYNTHETIC_CORPUS } from "./synthetic.js";

const asRead = (l: NonNullable<(typeof SYNTHETIC_CORPUS)[number]["label"]>): BrokerMailRead => ({
  kind: l.kind, asks: [...l.asks], urgency: l.urgency, references: [...l.references],
});

describe("broker mail replay score", () => {
  it("a read equal to every label passes the corpus", () => {
    const s = summarise(SYNTHETIC_CORPUS.map((i) => scoreRead(i.label!, asRead(i.label!))));
    expect(s).toMatchObject({ kind: 1, urgency: 1, passes: true, misses: [] });
    expect(s.asks.f1).toBe(1);
    expect(s.references).toMatchObject({ labelled: 8, found: 8, rate: 1, extra: 0 });
  });

  it("compares references in the stored normal form, so a copied label or dash is still the load", () => {
    const l = SYNTHETIC_CORPUS[0]!.label!;
    expect(scoreRead(l, { ...asRead(l), references: ["Load# 900-000-101"] }).references).toMatchObject({ found: true, extra: 0 });
    expect(scoreRead(l, { ...asRead(l), references: ["555-0101"] }).references).toMatchObject({ found: false, extra: 1 });
  });

  it("scores asks as sets, and an `other` beside a named ask is dropped as production drops it", () => {
    const l = SYNTHETIC_CORPUS[5]!.label!; // appointment + eta
    expect(scoreRead(l, { ...asRead(l), asks: ["eta", "other"] }).asks).toEqual({ right: 1, read: 1, labelled: 2 });
  });

  it("an email the model would not finish counts as wrong on every field it labels", () => {
    const scores = SYNTHETIC_CORPUS.map((i, n) => (n === 0 ? unreadScore(i.label!) : scoreRead(i.label!, asRead(i.label!))));
    const s = summarise(scores, 1);
    expect(s.notRead).toBe(1);
    expect(s.scored).toBe(9);
    expect(s.kind).toBeCloseTo(0.9);
    expect(s.references.rate).toBeCloseTo(7 / 8);
    expect(s.passes).toBe(false);
    expect(s.misses).toEqual(expect.arrayContaining([expect.stringMatching(/^kind/), expect.stringMatching(/^references/)]));
  });

  it("an empty corpus never passes", () => {
    expect(summarise([])).toMatchObject({ passes: false, misses: ["no labelled email"] });
  });

  it("holds the D-BMW12 bars", () => {
    expect(READ_PASS).toEqual({ kind: 0.95, asksF1: 0.85, urgency: 0.8, references: 0.9 });
  });
});

describe("broker mail replay corpus", () => {
  it("round-trips through its JSONL form", () => {
    expect(parseCorpus(serialiseCorpus(SYNTHETIC_CORPUS))).toEqual(SYNTHETIC_CORPUS);
  });

  it("refuses a line that is not a corpus item, naming the line", () => {
    expect(() => parseCorpus(`${JSON.stringify({ ...SYNTHETIC_CORPUS[0], id: "x" })}\n`)).toThrow(/corpus line 1: id/);
  });

  it("samples across matched and unmatched and every first ask, the same way for the same key", () => {
    const c = [
      ...Array.from({ length: 50 }, (_, i) => ({ messageId: `eta-${i}`, matched: true, wordAsks: ["eta"] })),
      { messageId: "pod-1", matched: true, wordAsks: ["pod"] },
      { messageId: "none-1", matched: false, wordAsks: [] },
    ];
    const s = stratifiedSample(c, 5, "k");
    expect(s.map((x) => x.messageId)).toEqual(expect.arrayContaining(["pod-1", "none-1"]));
    expect(s).toHaveLength(5);
    expect(stratifiedSample(c, 5, "k")).toEqual(s);
    expect(stratifiedSample(c, 500, "k")).toHaveLength(52);
  });

  it("names an email by a keyed pseudonym, never its id", () => {
    expect(pseudonym("k", "m1")).toMatch(/^bm-[0-9a-f]{12}$/);
    expect(pseudonym("k", "m1")).not.toBe(pseudonym("other", "m1"));
  });

  it("refuses a private directory inside the repository unless it is under .local/", () => {
    expect(() => assertPrivateDir("/repo/apps/api/fixtures", "/repo", "/")).toThrow(/repository is public/);
    expect(() => assertPrivateDir("/repo", "/repo", "/")).toThrow(/repository is public/);
    expect(() => assertPrivateDir("/repo/.localx", "/repo", "/")).toThrow(/repository is public/);
    expect(() => assertPrivateDir("/repo/.local/broker-mail", "/repo", "/")).not.toThrow();
    expect(() => assertPrivateDir("/home/me/corpus", "/repo", "/")).not.toThrow();
  });
});

describe("the synthetic corpus", () => {
  const text = JSON.stringify(SYNTHETIC_CORPUS);
  it("holds no address but example.com and no phone outside the 555-01xx fiction range", () => {
    for (const m of text.matchAll(/[A-Za-z0-9._-]+@([A-Za-z0-9.-]+)/g)) expect(m[1]).toMatch(/(^|\.)example\.com$/);
    for (const m of text.matchAll(/\b\d{3}[ .-]\d{4}\b/g)) expect(m[0]).toMatch(/^555[ .-]01\d\d$/);
    for (const i of SYNTHETIC_CORPUS) expect(i.fromDomain).toMatch(/(^|\.)example\.com$/);
  });
  it("is labelled throughout, so CI scores every email", () => {
    expect(SYNTHETIC_CORPUS.every((i) => i.label?.confirmedBy === "synthetic")).toBe(true);
  });
});
