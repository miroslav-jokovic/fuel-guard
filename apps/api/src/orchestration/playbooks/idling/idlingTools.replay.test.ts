import { describe, expect, it } from "vitest";
import { IDLING_READ_TOOLS, IDLING_WORKER_READ_TOOLS, idlingWorkerCard, ruleAnswer, type IdlingFacts, type OpenIdlingFacts } from "@silvicom/shared";
import { loadFixtures, revive } from "./replay/corpus.js";

// ORC-I1's read tools over the real corpus (ORC-I0, D-ORC76): every recorded decision point production stored,
// anonymised. Each tool must answer every point within its own schema — so a fact shape the field produced and the
// tests did not imagine (no HOS, a stop with no coordinates, an unknown temperature) cannot reach the model as a
// thrown turn — and `rule_answer` must agree with what the engine recorded the fixed rule deciding.

const points = loadFixtures().flatMap(({ file, fixture }) => fixture.input.points.map((p) => ({ file, p })));
const factsOf = (raw: Record<string, unknown>): OpenIdlingFacts | null => {
  const f = raw as unknown as IdlingFacts;
  return f.gate ? { ...f, gate: revive(f.gate) } : null;
};

describe("idling read tools over the recorded corpus (ORC-I1 on ORC-I0)", () => {
  it("the corpus has points to read", () => expect(points.length).toBeGreaterThan(100));

  it("every tool answers every recorded point within its schema", () => {
    const broken = points.flatMap(({ file, p }) => {
      const f = factsOf(p.facts);
      if (!f) return [];
      return IDLING_READ_TOOLS.flatMap((t) => {
        const r = t.output.safeParse(t.read(f));
        return r.success ? [] : [`${file} ${p.at} ${t.name}: ${r.error.issues[0]?.message}`];
      });
    });
    expect(broken).toEqual([]);
  });

  it("rule_answer says what the engine recorded the fixed rule deciding", () => {
    const disagree = points.flatMap(({ file, p }) => {
      const f = factsOf(p.facts);
      if (!f || p.recorded.startsWith("engine:")) return [];
      const a = ruleAnswer(f);
      const said = a.rule_says === "message" ? `send:${a.message_kind}` : `hold:${a.hold}`;
      const ok = p.recorded === "pass" ? said.startsWith("send:") : said === p.recorded;
      return ok ? [] : [`${file} ${p.at}: recorded ${p.recorded}, tool says ${said}`];
    });
    expect(disagree).toEqual([]);
  });

  // A closed stop (D-ORC112). The corpus keeps decision points, all on open stops, so each one is closed here — the
  // field's own fact shapes with `gate: null`, as a run's facts read once its stop ended mid-turn. The worker's wrapper
  // must answer every tool "stop open: false", never an assertion failure on `gate` that would end the turn thrown.
  it("each recorded point, its stop closed: every worker tool answers 'stop open: false' and throws nothing", () => {
    const broken = points.flatMap(({ file, p }) =>
      IDLING_WORKER_READ_TOOLS.flatMap((t) => {
        try {
          const facts = t.read({ ...(p.facts as unknown as IdlingFacts), gate: null }).facts;
          const open = facts.find((x) => x.id.endsWith(".stop_open"));
          return t.def.key === "idling_policy" || open?.value === false ? [] : [`${file} ${p.at} ${t.def.key}: no stop_open=false`];
        } catch (e) {
          return [`${file} ${p.at} ${t.def.key}: threw ${(e as Error).message}`];
        }
      }),
    );
    expect(broken).toEqual([]);
  });

  it("the worker's tools give every point unique fact ids, dated, with a fact for every message slot", () => {
    const broken = points.flatMap(({ file, p }) => {
      const f = factsOf(p.facts);
      if (!f) return [];
      const facts = IDLING_WORKER_READ_TOOLS.flatMap((t) => t.read(f).facts);
      const ids = facts.map((x) => x.id);
      const bad = [
        ...(new Set(ids).size === ids.length ? [] : ["duplicate ids"]),
        ...facts.filter((x) => !Number.isFinite(Date.parse(x.observedAt))).map((x) => `undated ${x.id}`),
        ...idlingWorkerCard.slots.filter((s) => !ids.includes(s.fromFact)).map((s) => `no fact for {${s.name}}`),
      ];
      return bad.map((b) => `${file} ${p.at}: ${b}`);
    });
    expect(broken).toEqual([]);
  });
});
