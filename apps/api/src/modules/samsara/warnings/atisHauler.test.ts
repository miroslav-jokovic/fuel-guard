import { describe, expect, it } from "vitest";
import type { GpsSample, TruckTrack } from "@silvicom/shared";
import { testEnv } from "../../../testing/testEnv.js";
import { findHaulers, HAULER_GROUP_MS, HAULER_WINDOWS_PER_RUN, haulerOf, haulerWindows, type HaulerQuestion } from "./atisHauler.js";

/**
 * Q-BD1 (2026-12-04): a trailer's tire lamp names the truck that was with the trailer when the lamp came
 * on — its GPS at that moment — not the trailer's five-day pairing.
 */

const AT = Date.parse("2026-12-03T15:00:00.000Z");
const q = (key: string, atMs = AT, trailer = "st-1"): HaulerQuestion => ({ key, trailerSamsaraId: trailer, at: new Date(atMs).toISOString() });
/** One point a minute from `fromMin` to `toMin` minutes around AT, heading east at highway speed. */
const drive = (dLat: number, fromMin = -20, toMin = 20, speedMph = 60): GpsSample[] =>
  Array.from({ length: toMin - fromMin + 1 }, (_, i) => ({ t: AT + (fromMin + i) * 60_000, lat: 40 + dLat, lng: -80 + (fromMin + i) * 0.015, speedMph }));

describe("haulerOf — the truck moving with the trailer when the lamp came on", () => {
  it("names the truck travelling with the trailer around the moment", () => {
    const trucks: TruckTrack[] = [{ vehicleId: "sv-741", gps: drive(0.0003) }, { vehicleId: "sv-797", gps: drive(0.5) }];
    expect(haulerOf(q("k"), drive(0), trucks)).toMatchObject({ key: "k", vehicleSamsaraId: "sv-741" });
  });

  it("looks only at the twenty minutes either side — the truck it was with yesterday does not count", () => {
    const yesterday = drive(0, -24 * 60 - 20, -24 * 60 + 20);
    const trucks: TruckTrack[] = [{ vehicleId: "sv-old", gps: drive(0.0003, -24 * 60 - 20, -24 * 60 + 20) }];
    expect(haulerOf(q("k"), [...yesterday, ...drive(0)], trucks).vehicleSamsaraId).toBeNull();
  });

  it("answers no truck, never a neighbour, when two trucks split the trailer's points", () => {
    const trucks: TruckTrack[] = [{ vehicleId: "a", gps: drive(0.0003, -20, 0) }, { vehicleId: "b", gps: drive(0.0003, 1, 20) }];
    expect(haulerOf(q("k"), drive(0), trucks).vehicleSamsaraId).toBeNull();
  });

  it("answers no truck for a trailer that sent no GPS", () => {
    expect(haulerOf(q("k"), [], [{ vehicleId: "a", gps: drive(0) }])).toMatchObject({ vehicleSamsaraId: null, coSamples: 0, confidence: null });
  });
});

describe("haulerWindows — lamps close together share one window of truck GPS", () => {
  it("groups lamps within half an hour of the window's first, oldest first", () => {
    const groups = haulerWindows([q("c", AT + HAULER_GROUP_MS + 1), q("a"), q("b", AT + HAULER_GROUP_MS)]);
    expect(groups.map((g) => g.map((x) => x.key))).toEqual([["a", "b"], ["c"]]);
  });
});

describe("findHaulers — what it asks Samsara", () => {
  const env = testEnv({ SAMSARA_MAX_RPS: 1000, SAMSARA_MAX_RETRIES: 0, SAMSARA_REQUEST_TIMEOUT_MS: 0 });

  it("asks a 40-minute window per group, trucks 20 to a request, at most four groups a tick", async () => {
    const calls: URL[] = [];
    const fetchImpl = (async (input: URL | string) => {
      const url = new URL(String(input));
      calls.push(url);
      const gps = (dLat: number) => drive(dLat).map((s) => ({ time: new Date(s.t).toISOString(), latitude: s.lat, longitude: s.lng, speedMilesPerHour: s.speedMph }));
      // Samsara pages one asset's points across pages: the trailer arrives in two halves.
      if (url.pathname.endsWith("/trailers/stats/history")) {
        const all = gps(0);
        const body = url.searchParams.get("after")
          ? { data: [{ id: "st-1", gps: all.slice(20) }], pagination: { hasNextPage: false } }
          : { data: [{ id: "st-1", gps: all.slice(0, 20) }], pagination: { hasNextPage: true, endCursor: "p2" } };
        return new Response(JSON.stringify(body));
      }
      const ids = (url.searchParams.get("vehicleIds") ?? "").split(",");
      return new Response(JSON.stringify({ data: ids.includes("sv-21") ? [{ id: "sv-21", gps: gps(0.0003) }] : [], pagination: { hasNextPage: false } }));
    }) as typeof fetch;
    const trucks = Array.from({ length: 25 }, (_, i) => `sv-${i}`);
    const questions = Array.from({ length: HAULER_WINDOWS_PER_RUN + 1 }, (_, i) => q(`k${i}`, AT + i * 2 * HAULER_GROUP_MS));
    const answers = await findHaulers({ env, token: "t", priority: "live", fetchImpl }, questions, trucks);

    expect(answers.map((a) => a.key)).toEqual(["k0", "k1", "k2", "k3"]);
    expect(answers[0]).toMatchObject({ vehicleSamsaraId: "sv-21" });
    const vehicleCalls = calls.filter((u) => u.pathname.endsWith("/vehicles/stats/history"));
    expect(vehicleCalls).toHaveLength(HAULER_WINDOWS_PER_RUN * 2);
    expect(vehicleCalls[0]!.searchParams.get("vehicleIds")!.split(",")).toHaveLength(20);
    expect(vehicleCalls[0]!.searchParams.get("startTime")).toBe("2026-12-03T14:40:00.000Z");
    expect(vehicleCalls[0]!.searchParams.get("endTime")).toBe("2026-12-03T15:20:00.000Z");
  });
});
