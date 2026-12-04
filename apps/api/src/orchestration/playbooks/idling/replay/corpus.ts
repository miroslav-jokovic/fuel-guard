// The idling worker's replay corpus (OPERATIONS-ORCHESTRATOR-PLAN ORC-I0, D-ORC76): every idling run the engine
// recorded since ORC-P1 went live (2026-12-03), turned into fixtures the CI replay loads, and the ~40 most recent
// "would text" problems turned into rows a person labels (Q-ORC37). Pure: no I/O, no clock — `exportCorpus.ts`
// reads production and calls these.
//
// ── WHAT A FIXTURE IS ────────────────────────────────────────────────────────────────────────────────────
// One ENDED run (its stop is over, so its outcome is known): the decision points the engine recorded — every
// `act`, and every `verify` whose answer differed from the one before (the engine itself writes a verify step only
// when its hold or facts changed, D-ORC43, and most of those repeat "stale position" or "quiet hours") — each with
// the facts it decided on (`detail.facts`, ORC-K5) and the decision recorded; plus what happened after (D-ORC76:
// the run's end, the episode's end reason and when, and whether IDLE-TEXTS really texted). The replay test runs
// today's gate over every point and must reach the recorded decision, so a fixture that stops replaying is a
// policy or gate change somebody has to name. I1 replays the worker over the same points.
//
// ── THIS REPOSITORY IS PUBLIC, SO A FIXTURE IS ANONYMISED, AND ONLY IN WAYS THE GATE CANNOT SEE ─────────────
// The recorded facts hold a driver's phone number, ids, the truck's unit number and exact positions. Each is
// replaced by something that gives the gate (`idleTextDecision`) the same answer — proven by the replay itself,
// which runs on the anonymised facts:
//   · every id (driver, Samsara driver, incident driver, run, episode) → a keyed pseudonym (`drv-…`, `sd-…`).
//     Equal ids stay equal, so "Samsara and HOS name different drivers" still compares the same way.
//   · the phone → one placeholder: the gate reads only whether there is one.
//   · the unit number → a keyed pseudonym `T…`: the gate never reads it; the message text would.
//   · every longitude (truck, stop) → shifted by one keyed amount per run. Distance (`metersBetween`, haversine)
//     depends on the longitude DIFFERENCE only, and the yard test is a translation-invariant ray cast, so every
//     "moved", "at the stop" and "at the yard" answer is unchanged. Quiet hours come from `state`, not position.
//   · the yards → one small circle at the truck when it was inside a yard, none when not: the gate asks only
//     "is the truck's latest position inside any yard", and the real yard outlines would undo the shift.
// The key is a secret (`ORC_REPLAY_KEY`, else the service-role key), so a pseudonym cannot be reversed from a
// known id, and re-exporting gives the same names (no churn in the diff). `lint:agent-fixtures` refuses a fixture
// holding anything shaped like a UUID or a phone number other than the placeholder.
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { IDLING_HOLDS, idlingDecision, insideFence, type IdlingFacts, type IdlingHold } from "@silvicom/shared";
import { z } from "zod";

/** The one phone number a fixture may hold. 555-01XX numbers are reserved for fiction. */
export const PLACEHOLDER_PHONE = "+15555550100";
/** The circle that stands in for "inside one of our yards" (any radius covering the point does). */
const YARD_STAND_IN_METERS = 50;

export type RecordedDecision = `send:${"first" | "second" | "evening"}` | "pass" | `hold:${string}` | `engine:${string}`;

const pointSchema = z.object({
  at: z.string(),
  kind: z.enum(["verify", "act"]),
  attempt: z.number().int().min(1),
  /** What the engine recorded: the text kind it would send, "pass" (verify said go), the gate's hold, or a rail's. */
  recorded: z.string().regex(/^(send:(first|second|evening)|pass|hold:[a-z_]+|engine:[a-z_]+)$/),
  facts: z.record(z.string(), z.unknown()),
}).strict();
export type ReplayPoint = z.infer<typeof pointSchema>;

const outcomeSchema = z.object({
  run_state: z.string(),
  run_outcome: z.string().nullable(),
  run_reason: z.string().nullable(),
  episode_end_reason: z.enum(["engine_off", "engine_on", "moved", "stale"]).nullable(),
  /** Minutes from the first "would text" to the episode's end; null when the run never reached a text. */
  ended_min_after_first_text: z.number().nullable(),
  /** D-ORC76's Shadow measure, over the record: idling stopped (engine off or truck moved) ≤ 15 min after it. */
  stopped_within_15_min: z.boolean().nullable(),
  idle_minutes: z.number(),
  /** IDLE-TEXTS' own sends for this stop (`idle_texts` rows with mode `sent`): a real text shapes the outcome. */
  texted_by_idle_texts: z.array(z.enum(["first", "second", "evening"])),
}).strict();

export const idlingReplayFixtureSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,60}$/),
  about: z.string().min(10),
  input: z.object({ points: z.array(pointSchema).min(1) }).strict(),
  /** Run-level: did the gate ever say a text was due at this stop. */
  expect: z.enum(["would_text", "held"]),
  outcome: outcomeSchema,
  recorded: z.object({
    source: z.literal("production"),
    exported_at: z.string(),
    playbook_version: z.number().int().min(1),
    anonymised: z.literal(true),
  }).strict(),
}).strict();
export type IdlingReplayFixture = z.infer<typeof idlingReplayFixtureSchema>;

// ── the rows exportCorpus reads (only the columns used) ─────────────────────────────────────────────────────
export interface RunRow { id: string; created_at: string; state: string; outcome: string | null; reason: string | null; source_id: string | null; vehicle_id: string | null; ended_at: string | null; playbook_version: number }
export interface StepRow { kind: string; outcome: string; hold_reason: string | null; step_key: string; attempt: number; detail: { facts?: unknown } | null; created_at: string }
export interface EpisodeRow { id: string; ended_at: string | null; end_reason: EpisodeEndReason | null; idle_minutes: number; state: string | null }
export type EpisodeEndReason = "engine_off" | "engine_on" | "moved" | "stale";

/** The decision a recorded step carries; null for a step that decided nothing (wait, resolve, escalate). */
export function recordedDecision(s: Pick<StepRow, "kind" | "outcome" | "hold_reason" | "step_key">): RecordedDecision | null {
  if (s.kind === "act" && s.outcome === "would_act") return `send:${s.step_key as "first" | "second" | "evening"}`;
  if (s.kind !== "verify") return null;
  if (s.outcome === "done") return "pass";
  if (s.outcome !== "held" || !s.hold_reason) return null;
  return (IDLING_HOLDS as readonly string[]).includes(s.hold_reason) ? `hold:${s.hold_reason}` : `engine:${s.hold_reason}`;
}

/**
 * The run's decision points, oldest first: every send and every "pass", the FIRST time each other decision appears
 * since the run's last send, and the last point. Steps without stored facts are skipped (the engine omits facts over
 * 4 KB, ORC-K5).
 *
 * Why not every change: measured on the first export (2026-12-04, 194 runs), a stop whose feed flaps writes
 * `stale_position` ↔ `quiet_hours` dozens of times (1,543 + 1,033 of 3,763 change points, up to 229 in one run,
 * 6.3 MB). A repeat of a decision already in the fixture asks the gate nothing new; the first of each after a send
 * keeps the recheck story the worker will replay (not due → stale → second text).
 */
export function compactSteps(steps: readonly StepRow[]): Array<{ step: StepRow; recorded: RecordedDecision }> {
  const decided = [...steps]
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .flatMap((step) => {
      const recorded = recordedDecision(step);
      return recorded && step.detail?.facts ? [{ step, recorded }] : [];
    });
  let seen = new Set<string>();
  return decided.filter((p, i) => {
    if (p.recorded.startsWith("send:")) { seen = new Set(); return true; }
    const keep = p.recorded === "pass" || !seen.has(p.recorded) || i === decided.length - 1;
    seen.add(p.recorded);
    return keep;
  });
}

/** Keyed pseudonyms and the run's longitude shift. Same key + same id = same name, across exports. */
export function makeAnonymiser(key: string) {
  const mac = (text: string) => createHmac("sha256", key).update(text).digest("hex");
  return {
    id: (prefix: string, id: string) => `${prefix}-${mac(`${prefix}:${id}`).slice(0, 10)}`,
    unit: (unit: string) => `T${parseInt(mac(`unit:${unit}`).slice(0, 6), 16) % 9000 + 1000}`,
    /** 4–9 degrees east or west, from the run id: lands every US position somewhere else, keeps every distance. */
    lngShift: (runId: string) => {
      const h = parseInt(mac(`lng:${runId}`).slice(0, 8), 16);
      return (h % 2 === 0 ? 1 : -1) * (4 + (h % 50_000) / 10_000);
    },
  };
}
export type Anonymiser = ReturnType<typeof makeAnonymiser>;

type Gate = NonNullable<IdlingFacts["gate"]>;
type Json = Record<string, unknown>;

// Not rounded: a rounded longitude could move a truck a few centimetres across a 150 m or 800 m mark.
const shiftPoint = <P extends { lat: number; lng: number }>(p: P, d: number): P => ({ ...p, lng: p.lng + d });

/** One step's recorded facts, anonymised so the gate's answer cannot change (header). */
export function anonymiseFacts(raw: unknown, anon: Anonymiser, runId: string): Json {
  const f = structuredClone(raw) as IdlingFacts & Json;
  const d = anon.lngShift(runId);
  if (f.driverId) f.driverId = anon.id("drv", f.driverId);
  f.unitNumber = f.unitNumber ? anon.unit(f.unitNumber) : f.unitNumber;
  f.carrier = "Carrier";
  // The place name is an address (ORC-I1's `{place}` slot); the gate never reads it.
  if (f.place) f.place = "A place";
  const g = f.gate as (Gate & { now: string | Date }) | null;
  if (g) {
    // Decide the yard answer on the REAL position, then drop the outlines.
    const insideYard = idlingDecisionInsideYard(raw as IdlingFacts);
    g.episode = {
      ...g.episode,
      startedAt: shiftPoint(g.episode.startedAt, d),
      latest: shiftPoint(g.episode.latest, d),
    };
    g.stops = g.stops.map((s) => (s.lat === null || s.lng === null ? s : { ...s, lng: s.lng + d }));
    g.yards = insideYard ? [{ kind: "circle", center: { lat: g.episode.latest.lat, lng: g.episode.latest.lng }, radiusMeters: YARD_STAND_IN_METERS }] : [];
    if (g.hos) g.hos = { ...g.hos, samsaraDriverId: anon.id("sd", g.hos.samsaraDriverId) };
    if (g.incidentDriverId) g.incidentDriverId = anon.id("sd", g.incidentDriverId);
    if (g.driver) g.driver = { ...g.driver, phone: g.driver.phone ? PLACEHOLDER_PHONE : null };
  }
  return f;
}

/** Whether the truck's latest position is inside any yard, by the gate's own fence test (`insideFence`). */
function idlingDecisionInsideYard(f: IdlingFacts): boolean {
  return !!f.gate && f.gate.yards.some((y) => insideFence(f.gate!.episode.latest, y));
}

/** Recorded JSON → the gate's facts (`now` is a Date there, an ISO string in the record). */
export function revive(gate: unknown): Gate {
  const g = gate as Gate & { now: string | Date };
  return { ...g, now: new Date(g.now) };
}

/** Today's gate over one recorded point, in the recorded decision's words. */
export function replayPoint(p: ReplayPoint): RecordedDecision {
  const f = p.facts as unknown as IdlingFacts;
  const d = idlingDecision({ ...f, gate: f.gate ? revive(f.gate) : null });
  return "send" in d ? `send:${d.send}` : `hold:${d.hold as IdlingHold}`;
}

/** Whether a replayed decision agrees with what was recorded ("pass" = the gate said send, any kind). */
export function agrees(recorded: string, replayed: RecordedDecision): boolean | "engine" {
  if (recorded.startsWith("engine:")) return "engine";
  if (recorded === "pass") return replayed.startsWith("send:");
  return recorded === replayed;
}

export interface IdleTextSent { kind: "first" | "second" | "evening"; mode: string }

/** A run → its fixture; null when it has no decision point with facts. */
export function fixtureFromRun(run: RunRow, steps: readonly StepRow[], episode: EpisodeRow | null, texts: readonly IdleTextSent[], anon: Anonymiser, exportedAt: string): IdlingReplayFixture | null {
  const points = compactSteps(steps);
  if (points.length === 0) return null;
  const firstSend = points.find((p) => p.recorded.startsWith("send:"));
  const endedAfter = firstSend && episode?.ended_at ? round1((Date.parse(episode.ended_at) - Date.parse(firstSend.step.created_at)) / 60_000) : null;
  const stoppedBy = episode?.end_reason === "engine_off" || episode?.end_reason === "moved";
  const day = run.created_at.slice(0, 10);
  const name = `${day}-${anon.id("run", run.id).slice(4)}`;
  const sends = points.filter((p) => p.recorded.startsWith("send:")).map((p) => p.recorded.slice(5));
  return {
    name,
    about: `Idling stop of ${day} in ${episode?.state ?? "an unknown state"}, ${episode?.idle_minutes ?? 0} min: ${sends.length ? `would text ${sends.join(", ")}` : "held throughout"}; ended ${episode?.end_reason ?? "unknown"}.`,
    input: { points: points.map((p) => ({ at: p.step.created_at, kind: p.step.kind as "verify" | "act", attempt: p.step.attempt, recorded: p.recorded, facts: anonymiseFacts(p.step.detail!.facts, anon, run.id) })) },
    expect: firstSend ? "would_text" : "held",
    outcome: {
      run_state: run.state,
      run_outcome: run.outcome,
      run_reason: run.reason,
      episode_end_reason: episode?.end_reason ?? null,
      ended_min_after_first_text: endedAfter,
      stopped_within_15_min: endedAfter === null ? null : stoppedBy && endedAfter <= 15,
      idle_minutes: episode?.idle_minutes ?? 0,
      texted_by_idle_texts: texts.filter((t) => t.mode === "sent").map((t) => t.kind),
    },
    recorded: { source: "production", exported_at: exportedAt, playbook_version: run.playbook_version, anonymised: true },
  };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The committed corpus: `idling/fixtures/`. */
export const IDLING_FIXTURES_DIR = new URL("../fixtures/", import.meta.url);

/** Every fixture, parsed, in file-name order; a file whose `name` is not its file name throws. */
export function loadFixtures(dir: URL = IDLING_FIXTURES_DIR): Array<{ file: string; fixture: IdlingReplayFixture }> {
  return readdirSync(dir).filter((n) => n.endsWith(".json")).sort().map((file) => {
    const fixture = idlingReplayFixtureSchema.parse(JSON.parse(readFileSync(new URL(file, dir), "utf8")));
    if (`${fixture.name}.json` !== file) throw new Error(`${file}: its name is "${fixture.name}"`);
    return { file, fixture };
  });
}
