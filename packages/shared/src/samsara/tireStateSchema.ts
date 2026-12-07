/**
 * The stored shape of the tire data contract's fold state (ORC-T1 v2, T1-5; table `tire_sensor_states.state`,
 * migration 0729). The fold owns the shape (`TireSensorState`, tireSignal.ts); this is the gate a stored
 * document passes before the fold trusts it again. A document that fails (a hand edit, a shape from a future
 * version rolled back) is not repaired: the position starts learning again from empty, and the caller counts it
 * — three days of learning lost beats a slope or a yardstick invented from a half-read document.
 */
import { z } from "zod";
import type { TireEncodingSource } from "./tireFrame.js";
import type { TireEncoding, TireSensorState } from "./tireSignal.js";

const iso = z.string().refine((s) => Number.isFinite(Date.parse(s)), "not a timestamp");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// zod 4 refuses Infinity and NaN for every z.number() already.
const finite = z.number();

export const tireSensorStateSchema = z
  .object({
    slope: z.object({ w: finite.nonnegative(), meanT: finite, meanP: finite, ctt: finite, ctp: finite }).strict(),
    ring: z.array(z.object({ day, medianKpa: finite, baroKpa: finite.nullable(), n: z.number().int().nonnegative() }).strict()),
    today: z
      .object({
        day,
        counts: z.record(z.string(), z.number().int().nonnegative()),
        n: z.number().int().nonnegative(),
        baroSum: finite,
        baroN: z.number().int().nonnegative(),
      })
      .strict()
      .nullable(),
    recent: z.array(z.object({ at: iso, correctedKpa: finite }).strict()),
    lastAt: iso.nullable(),
    lastKpa: finite.nullable(),
    lastTempC: finite.nullable(),
    firstSeenAt: iso.nullable(),
    dropoutSince: iso.nullable(),
    dropoutCount: z.number().int().nonnegative(),
    flatSince: iso.nullable(),
    flatCount: z.number().int().nonnegative(),
  })
  .strict();

// The schema and the fold's type must describe the same document; a field added to one and not the other fails
// the build here rather than a poll in production.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameShape: Same<z.infer<typeof tireSensorStateSchema>, TireSensorState> = true;
void sameShape;

/** The signal episodes' kinds (`tire_signal_episodes.kind`, 0729's CHECK lists the same five). */
export const TIRE_SIGNAL_KINDS = ["flat", "air_loss", "slow_leak", "dead_sensor", "hot_wheel"] as const;
export type TireSignalKind = (typeof TIRE_SIGNAL_KINDS)[number];

/** The stored document as the fold's state, or null when it does not pass (the caller restarts it from empty). */
export function parseTireSensorState(doc: unknown): TireSensorState | null {
  const r = tireSensorStateSchema.safeParse(doc);
  return r.success ? r.data : null;
}

/** One truck's stored tire facts (`tire_truck_states`). */
export interface TireTruckState {
  vehicleId: string;
  encoding: TireEncoding;
  encodingSource: TireEncodingSource;
  encodingProvenAt: string | null;
  baroKpa: number | null;
  baroAt: string | null;
  /** `"<posA>|<posB>"` → last swap time. */
  swaps: Record<string, string>;
  /** position → usual °C over the truck's other tires. */
  usualExcess: Record<string, number>;
}

/** One stored signal episode (`tire_signal_episodes`). */
export interface TireSignalEpisode {
  id: string;
  vehicleId: string;
  /** One position, or a swapped pair, sorted. */
  positions: string[];
  kind: TireSignalKind;
  startedAt: string;
  lastAt: string;
  endedAt: string | null;
  peak: number | null;
  detail: Record<string, unknown>;
}

/** An episode's identity on its truck: kind + its sorted positions (one open per identity, 0729's unique index). */
export const tireSignalKey = (kind: TireSignalKind, positions: readonly string[]): string => `${kind}\u0000${[...positions].sort().join(",")}`;
