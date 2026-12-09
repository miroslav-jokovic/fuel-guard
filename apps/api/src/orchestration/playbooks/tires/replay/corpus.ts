// The tire playbook's labelled replay corpus (ORC-T1 v2, T1-7; plan `orchestrator-log/2026-12-06-ORC-T1-v2-plan.md`).
// Pure: no I/O but reading the committed fixtures, no clock — `exportCorpus.ts` reads production and calls these.
//
// ── WHAT A FIXTURE IS ────────────────────────────────────────────────────────────────────────────────────
// One truck over a window of days: every tire's pressure and temperature as Samsara recorded them (`/readings/history`,
// the temperature kept only where it was taken at the pressure's own instant — the collector's pairing rule), the
// truck's barometer, and the shop's tire jobs on that truck in the window. The jobs are the LABELS: a FleetPal work
// order is a record a person made after looking at the tire (D-ORC112 counts only such labels), so "a flat" here is
// what the shop wrote, never what the fold thought. The replay runs today's collector fold (`foldTruckPoll`, the same
// function production runs every five minutes) over the readings, poll by poll, and scores the episodes it opens
// against the jobs. A fixture that stops scoring the way it did is a fold or threshold change somebody has to name.
//
// ── THIS REPOSITORY IS PUBLIC, SO A FIXTURE IS ANONYMISED ───────────────────────────────────────────────────
// Tire readings hold no position, phone or name; what could identify a truck is its unit number, its Samsara id, the
// dates, and the shop's words. So:
//   · the truck → a keyed pseudonym `T…` (HMAC); its Samsara id and unit number are never written.
//   · the dates → shifted back by a keyed whole number of WEEKS per truck, so time of day and weekday (what the
//     fold's day ring and the weather see) are unchanged and the calendar date is not the real one.
//   · a job → only the kind `jobKind` reads from it (flat, repair, replace, check) and the axle group; the shop's
//     text names the mechanic and the account, and stays out.
//   · the truck's make, model and year stay: a fleet has dozens of each, and the sensor encoding is inherited by them.
// The key is a secret (`ORC_REPLAY_KEY`, else the service-role key), so a pseudonym or a shift cannot be reversed, and
// re-exporting gives the same names. `lint:agent-fixtures` refuses a fixture holding a UUID or a phone number.
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { foldTruckPoll, TIRE_DEAD_AFTER_JOB_MS, TIRE_JOB_BEFORE_MS, tiresPlaybook, type TirePollReading, type TireSensorState, type TireSignalEpisode, type TireTruckState } from "@silvicom/shared";
import { z } from "zod";

/** The anonymisation this module writes; `lint:agent-fixtures` and the manifest hold the corpus to it. */
export const ANONYMISATION_VERSION = 1;
/** A fixture holds no position at all; the gate reads this box from every corpus, so it is declared all the same. */
export const NORTH_AMERICA = { south: 5, north: 84, west: -170, east: -50 } as const;
export const MANIFEST_FILE = "manifest.json";
export const TIRES_FIXTURES_DIR = new URL("../fixtures/", import.meta.url);
/** The collector's cadence: one `/readings/latest` a five minutes, which sees the newest reading of each tire. */
export const POLL_MS = 5 * 60_000;
/** A shop job explains a flat that was open in this window around the job (the job is dated when the order opened). */
export const FLAT_BEFORE_JOB_MS = 96 * 3_600_000;
export const FLAT_AFTER_JOB_MS = 24 * 3_600_000;
/** An air loss that ends this close before a flat on the same tire is the flat's beginning. */
export const LED_TO_FLAT_MS = 3_600_000;
/** Air loss "leads" to a shop job when it opened in the week before it (T1-Q1's band table). */
export const LEAD_BEFORE_JOB_MS = 7 * 86_400_000;

export type TireJobKind = "flat" | "repair" | "replace" | "check";

/**
 * What a shop job says about a tire, read from its name and description. Order matters: "flat … replaced with new" is a
 * flat that was replaced, and a flat is what the replay must have seen.
 */
export function jobKind(text: string): TireJobKind {
  const t = text.toLowerCase();
  if (/\bflat\b|blow ?out|blew|off the rim|bolt in (the )?tire|nail|puncture/.test(t)) return "flat";
  if (/repair|patch|plug/.test(t)) return "repair";
  if (/check|air pressure|inflat/.test(t)) return "check";
  return "replace";
}

/** The axle group a job names, when it names one. */
export function jobAxles(text: string): "steer" | "drive" | null {
  const t = text.toLowerCase();
  if (/steer|\b[lr]f\b|front (left|right)|(left|right) front/.test(t) && !/drive|rear|middle|axel|axle/.test(t)) return "steer";
  if (/drive|rear|middle|axel|axle|\b[lr]r[io]\b|\b[lr]f[io]\b/.test(t)) return "drive";
  return null;
}

// ── The packed series ──────────────────────────────────────────────────────────────────────────────────
// Three bytes a reading: minutes since the previous one (255 = two more bytes follow), kPa / 4 (Samsara reports tire
// pressure in steps of 4 kPa — measured over all 1.5 M readings of the 2026-12-06 study, none off the step), and
// °C + 60 (255 = no temperature at that instant). base64url, so a fixture holds no '+' a phone check could read.

export interface PackedReading { t: number; kpa: number; tempC: number | null }

function pushMinutes(out: number[], minutes: number): void {
  if (minutes < 255) out.push(minutes);
  else out.push(255, (minutes >> 8) & 255, minutes & 255);
}

/** The byte at `i` (a packed series is read only inside its own length). */
const at = (b: Buffer, i: number): number => b.readUInt8(i);

function readMinutes(b: Buffer, i: number): [number, number] {
  return at(b, i) === 255 ? [(at(b, i + 1) << 8) | at(b, i + 2), i + 3] : [at(b, i), i + 1];
}

export function packTire(rows: readonly PackedReading[], startMs: number): string {
  const out: number[] = [];
  let prev = startMs;
  for (const r of rows) {
    if (r.kpa % 4 !== 0 || r.kpa < 0 || r.kpa > 1016) throw new Error(`kPa ${r.kpa} is off Samsara's 4 kPa step`);
    if (r.tempC !== null && (!Number.isInteger(r.tempC) || r.tempC < -60 || r.tempC > 194)) throw new Error(`°C ${r.tempC} does not pack`);
    pushMinutes(out, Math.round((r.t - prev) / 60_000));
    prev += Math.round((r.t - prev) / 60_000) * 60_000;
    out.push(r.kpa / 4, r.tempC === null ? 255 : r.tempC + 60);
  }
  return Buffer.from(out).toString("base64url");
}

export function unpackTire(packed: string, startMs: number): PackedReading[] {
  const b = Buffer.from(packed, "base64url");
  const rows: PackedReading[] = [];
  let t = startMs;
  for (let i = 0; i < b.length; ) {
    const [m, j] = readMinutes(b, i);
    t += m * 60_000;
    rows.push({ t, kpa: at(b, j) * 4, tempC: at(b, j + 1) === 255 ? null : at(b, j + 1) - 60 });
    i = j + 2;
  }
  return rows;
}

/** Barometer: minutes, then tenths of a kPa in two bytes. */
export function packBaro(rows: readonly { t: number; kpa: number }[], startMs: number): string {
  const out: number[] = [];
  let prev = startMs;
  for (const r of rows) {
    const m = Math.round((r.t - prev) / 60_000);
    pushMinutes(out, m);
    prev += m * 60_000;
    const d = Math.round(r.kpa * 10);
    out.push((d >> 8) & 255, d & 255);
  }
  return Buffer.from(out).toString("base64url");
}

export function unpackBaro(packed: string, startMs: number): { t: number; kpa: number }[] {
  const b = Buffer.from(packed, "base64url");
  const rows: { t: number; kpa: number }[] = [];
  let t = startMs;
  for (let i = 0; i < b.length; ) {
    const [m, j] = readMinutes(b, i);
    t += m * 60_000;
    rows.push({ t, kpa: ((at(b, j) << 8) | at(b, j + 1)) / 10 });
    i = j + 2;
  }
  return rows;
}

// ── The fixture ────────────────────────────────────────────────────────────────────────────────────────

const tireJobSchema = z.object({ atMin: z.number().int(), kind: z.enum(["flat", "repair", "replace", "check"]), axles: z.enum(["steer", "drive"]).nullable() }).strict();
export type TireJob = z.infer<typeof tireJobSchema>;

export const tireReplayFixtureSchema = z.object({
  name: z.string().regex(/^T[0-9a-f]{6}-w\d+$/),
  about: z.string(),
  /** "flat" — the shop wrote a flat; "shop" — other tire work; "clean" — no tire job in the window. */
  expect: z.enum(["flat", "shop", "clean"]),
  recorded: z.object({ source: z.literal("production"), anonymisation: z.literal(ANONYMISATION_VERSION) }).strict(),
  input: z.object({
    vehicle: z.object({ make: z.string().nullable(), model: z.string().nullable(), year: z.number().int().nullable() }).strict(),
    start: z.iso.datetime(),
    days: z.number().int().positive(),
    baro: z.string(),
    tires: z.record(z.string().regex(/^axle[1-6]tirefromleft[1-4]$/), z.string()),
    jobs: z.array(tireJobSchema),
  }).strict(),
}).strict();
export type TireReplayFixture = z.infer<typeof tireReplayFixtureSchema>;

export function loadFixtures(dir: URL = TIRES_FIXTURES_DIR): Array<{ file: string; fixture: TireReplayFixture }> {
  return readdirSync(dir).filter((n) => n.endsWith(".json") && n !== MANIFEST_FILE).sort().map((file) => {
    const fixture = tireReplayFixtureSchema.parse(JSON.parse(readFileSync(new URL(file, dir), "utf8")));
    if (`${fixture.name}.json` !== file) throw new Error(`${file}: its name is "${fixture.name}"`);
    return { file, fixture };
  });
}

export interface Anonymiser {
  truck: (vehicleId: string) => string;
  /** Whole weeks (1..52) this truck's dates move back. */
  shiftMs: (vehicleId: string) => number;
}

export function makeAnonymiser(key: string): Anonymiser {
  const mac = (s: string) => createHmac("sha256", key).update(s).digest();
  return {
    truck: (id) => `T${mac(`truck:${id}`).toString("hex").slice(0, 6)}`,
    shiftMs: (id) => (1 + (mac(`shift:${id}`).readUInt32BE(0) % 52)) * 7 * 86_400_000,
  };
}

// ── The replay ─────────────────────────────────────────────────────────────────────────────────────────

export interface ReplayedEpisode {
  kind: TireSignalEpisode["kind"];
  positions: string[];
  startMs: number;
  endMs: number | null;
  peak: number | null;
}

export interface ReplayResult {
  episodes: ReplayedEpisode[];
  polls: number;
  encoding: TireTruckState["encoding"];
  encodingSource: TireTruckState["encodingSource"];
}

/**
 * Today's collector fold over one fixture, poll by poll: each five-minute poll sees, per tire, the newest reading taken
 * since the poll before (what `/readings/latest` answers), and the newest barometer. The encoding starts unknown — a
 * replay of one truck has no fleet to inherit from, so a flat must prove it, as on a truck whose model nobody proved.
 */
export function replayFixture(fx: TireReplayFixture, fleetSlopes: readonly (number | null)[] = []): ReplayResult {
  const start = Date.parse(fx.input.start);
  const end = start + fx.input.days * 86_400_000;
  const series = Object.entries(fx.input.tires).map(([position, packed]) => ({ position, rows: unpackTire(packed, start), i: 0 }));
  const baro = unpackBaro(fx.input.baro, start);
  let bi = 0;
  let sensors = new Map<string, TireSensorState>();
  let truck: TireTruckState | null = null;
  let open: TireSignalEpisode[] = [];
  const episodes: ReplayedEpisode[] = [];
  const byId = new Map<string, ReplayedEpisode>();
  let polls = 0;
  for (let poll = start + POLL_MS; poll <= end + POLL_MS; poll += POLL_MS) {
    const readings: TirePollReading[] = [];
    for (const s of series) {
      let newest: PackedReading | null = null;
      for (;;) {
        const r = s.rows[s.i];
        if (!r || r.t > poll) break;
        newest = r;
        s.i++;
      }
      if (newest) readings.push({ position: s.position, kpa: newest.kpa, tempC: newest.tempC, at: new Date(newest.t).toISOString() });
    }
    while ((baro[bi + 1]?.t ?? Infinity) <= poll) bi++;
    const bNow = baro[bi];
    const b = bNow && bNow.t <= poll ? { kpa: bNow.kpa, at: new Date(bNow.t).toISOString() } : null;
    if (readings.length === 0) continue;
    polls++;
    const out = foldTruckPoll({ vehicleId: fx.name, truck, encoding: truck?.encoding ?? "unknown", sensors, open, readings, baro: b, fleetSlopes });
    sensors = new Map([...sensors, ...out.sensors]);
    truck = out.truck;
    const ended = new Set<string>();
    for (const c of out.changed) {
      const e = byId.get(c.id)!;
      e.peak = c.peak;
      if (c.endedAt) {
        e.endMs = Date.parse(c.endedAt);
        ended.add(c.id);
      }
    }
    open = open.flatMap((x) => (ended.has(x.id) ? [] : [out.changed.find((c) => c.id === x.id) ?? x]));
    for (const o of out.opened) {
      const id = `${fx.name}-${episodes.length}`;
      const e: ReplayedEpisode = { kind: o.kind, positions: o.positions, startMs: Date.parse(o.startedAt), endMs: null, peak: o.peak };
      episodes.push(e);
      byId.set(id, e);
      open.push({ ...o, id });
    }
  }
  return { episodes, polls, encoding: truck?.encoding ?? "unknown", encodingSource: truck?.encodingSource ?? "none" };
}

// ── The score ──────────────────────────────────────────────────────────────────────────────────────────

const overlaps = (e: ReplayedEpisode, from: number, to: number) => e.startMs <= to && (e.endMs ?? Infinity) >= from;

export interface FixtureScore {
  /** Each flat job, and whether a flat episode was open around it. */
  flatJobs: Array<{ atMin: number; seen: boolean }>;
  /** Flat episodes no shop job explains (the shop's own record says nothing happened to a tire then). */
  unexplainedFlats: number;
}

export function scoreFixture(fx: TireReplayFixture, r: ReplayResult): FixtureScore {
  const start = Date.parse(fx.input.start);
  const flats = r.episodes.filter((e) => e.kind === "flat");
  const jobAt = (j: TireJob) => start + j.atMin * 60_000;
  const flatJobs = fx.input.jobs.filter((j) => j.kind === "flat").map((j) => ({ atMin: j.atMin, seen: flats.some((e) => overlaps(e, jobAt(j) - FLAT_BEFORE_JOB_MS, jobAt(j) + FLAT_AFTER_JOB_MS)) }));
  const explained = (e: ReplayedEpisode) => fx.input.jobs.some((j) => overlaps(e, jobAt(j) - FLAT_BEFORE_JOB_MS, jobAt(j) + FLAT_AFTER_JOB_MS));
  return { flatJobs, unexplainedFlats: flats.filter((e) => !explained(e)).length };
}

/** T1-Q1's table: air-loss episodes by peak band, split by whether a shop job on the truck followed within a week. */
export function airLossBands(rows: ReadonlyArray<{ fx: TireReplayFixture; r: ReplayResult }>, bands: readonly number[] = [0.1, 0.15, 0.2, 0.3]) {
  return bands.map((band) => {
    let beforeJob = 0;
    let clean = 0;
    let otherwise = 0;
    for (const { fx, r } of rows) {
      const start = Date.parse(fx.input.start);
      for (const e of r.episodes) {
        if (e.kind !== "air_loss" || (e.peak ?? 0) < band) continue;
        if (fx.expect === "clean") clean++;
        else if (fx.input.jobs.some((j) => e.startMs <= start + j.atMin * 60_000 && e.startMs >= start + j.atMin * 60_000 - LEAD_BEFORE_JOB_MS)) beforeJob++;
        else otherwise++;
      }
    }
    return { band, beforeJob, otherwise, clean };
  });
}

/**
 * The shop-only kinds (`slow_leak`, `dead_sensor`, `hot_wheel`) against the shop's own tire jobs, the way
 * `airLossBands` scores air loss: opened in the week BEFORE a tire job on the truck, on a job truck otherwise, or on a
 * truck with no tire job at all. `afterJob` counts those that opened in the week AFTER a tire job ("dead since the
 * tire was worked on", HQ4). The corpus's jobs are tire jobs only (`TireJobKind`), so a hot wheel's own causes —
 * brakes, hubs, bearings — are not in it, and its column here cannot say whether one was real.
 */
export function shopKindTable(rows: ReadonlyArray<{ fx: TireReplayFixture; r: ReplayResult }>) {
  const kinds = ["slow_leak", "dead_sensor", "hot_wheel"] as const;
  return kinds.map((kind) => {
    let beforeJob = 0;
    let otherwise = 0;
    let clean = 0;
    let afterJob = 0;
    const trucks = new Set<string>();
    for (const { fx, r } of rows) {
      const start = Date.parse(fx.input.start);
      const jobs = fx.input.jobs.map((j) => start + j.atMin * 60_000);
      for (const e of r.episodes) {
        if (e.kind !== kind) continue;
        trucks.add(fx.name);
        if (jobs.some((at) => e.startMs >= at && e.startMs - at <= TIRE_DEAD_AFTER_JOB_MS)) afterJob++;
        if (fx.expect === "clean") clean++;
        else if (jobs.some((at) => e.startMs <= at && e.startMs >= at - LEAD_BEFORE_JOB_MS)) beforeJob++;
        else otherwise++;
      }
    }
    return { kind, beforeJob, otherwise, clean, afterJob, trucks: trucks.size };
  });
}

// ── Today's gate over the corpus ───────────────────────────────────────────────────────────────────────

export interface CorpusVerdict {
  kind: "flat" | "air_loss";
  /** What the gate says as the episode opens: "text", or the hold. */
  verdict: string;
  /** A shop job explains the episode (a tire job around it, as `scoreFixture` reads one). */
  explained: boolean;
}

/**
 * The playbook's gate on each flat and air-loss episode the replay opens, as the runner would judge it the moment the
 * episode opens: the shop's jobs opened from TIRE_JOB_BEFORE_MS before it up to that moment (a job opened later did not
 * exist yet), a driver on the truck, nothing told. An air loss is judged at its worst (`peak`): the replay keeps no
 * per-poll loss, and the gate texts the first time the loss is past the line. Everything else in the facts is what a
 * replay cannot know (driver, readings' age), set so it never holds.
 */
export function corpusVerdicts(fx: TireReplayFixture, r: ReplayResult): CorpusVerdict[] {
  const start = Date.parse(fx.input.start);
  const jobAt = (j: TireJob) => start + j.atMin * 60_000;
  const explainedEp = (e: ReplayedEpisode) => fx.input.jobs.some((j) => overlaps(e, jobAt(j) - FLAT_BEFORE_JOB_MS, jobAt(j) + FLAT_AFTER_JOB_MS));
  // An air loss that ended in a flat on the same tire is that flat's beginning, explained when the flat is (800's rear
  // tire lost air for two hours, went flat, and was repaired four days later).
  const ledToExplainedFlat = (e: ReplayedEpisode) =>
    e.kind === "air_loss" &&
    r.episodes.some((f) => f.kind === "flat" && f.positions.join() === e.positions.join() && f.startMs >= e.startMs && f.startMs - (e.endMs ?? e.startMs) <= LED_TO_FLAT_MS && explainedEp(f));
  return r.episodes.flatMap((e) => {
    if (e.kind !== "flat" && e.kind !== "air_loss") return [];
    const job = fx.input.jobs.some((j) => jobAt(j) >= e.startMs - TIRE_JOB_BEFORE_MS && jobAt(j) <= e.startMs);
    const at = new Date(e.startMs).toISOString();
    const g = tiresPlaybook.gate({
      open: true,
      reading: null,
      signal: { kind: e.kind, positions: e.positions, startedAt: at, lastAt: at, lossNow: e.kind === "air_loss" ? e.peak : null, peak: e.peak, commonModeChecked: true, gaugeNowKpa: null, gaugeUsualKpa: null },
      encoding: "unknown",
      encodingSource: "none",
      tireJobAt: job ? at : null,
      driverId: "replay",
      carrier: "",
      unitNumber: "",
      positionName: "",
      toldBands: [],
    });
    return [{ kind: e.kind, verdict: "act" in g ? "text" : g.hold, explained: explainedEp(e) || ledToExplainedFlat(e) }];
  });
}
