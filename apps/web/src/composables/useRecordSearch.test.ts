import { beforeEach, describe, expect, it, vi } from "vitest";
import { MODULE_KEYS, type ModuleSet } from "@silvicom/shared";
import { buildNavGroups } from "@/lib/nav";
import { paletteEntries } from "@/lib/commandPalette";
import { searchableKinds } from "@/lib/recordSearch";

/**
 * The palette's record reads (D-SB8): each kind asks its own table the way its list page does, and
 * one kind failing names itself while the others still answer.
 */
const reads: Array<{ table: string; ops: Array<[string, unknown[]]> }> = [];
const failing = new Set<string>();
let tableRows: Record<string, unknown[]> = {}
const defaultRows: Record<string, unknown[]> = {
  vehicles: [{ id: "v1", unit_number: "1042", year: 2021, make: "Freightliner", model: "Cascadia", status: "retired" }],
  trailers: [{ id: "t1", unit_number: "T1042", make: "Utility", trailer_type: "reefer" }],
  drivers: [{ id: "d1", full_name: "Ana Petrovic", employee_id: "1042", status: "on_leave" }],
};

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: (table: string) => {
      const read = { table, ops: [] as Array<[string, unknown[]]> };
      reads.push(read);
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "or", "in", "order", "limit"]) {
        chain[m] = (...args: unknown[]) => {
          read.ops.push([m, args]);
          return chain;
        };
      }
      chain.then = (resolve: (v: unknown) => void) =>
        resolve(failing.has(table) ? { data: null, error: { message: "boom" } } : { data: tableRows[table] ?? [], error: null });
      return chain;
    },
  },
}));

const apiCalls: string[] = [];
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (url: string) => {
    apiCalls.push(url);
    return failing.has("loads")
      ? { ok: false, status: 500, error: { code: "error", message: "boom" } }
      : { ok: true, status: 200, data: { loads: [{ id: "l1", ref: "L1042", customer_name: "ACME FOODS", driver_name: null }] } };
  }),
}));

const { runRecordSearch, withPlaces } = await import("./useRecordSearch");

const allModules = new Set(MODULE_KEYS) as unknown as ModuleSet;
const kinds = searchableKinds(paletteEntries(buildNavGroups("admin", allModules), []), () => true);

beforeEach(() => {
  reads.length = 0;
  apiCalls.length = 0;
  failing.clear();
  tableRows = { ...defaultRows };
});

describe("runRecordSearch", () => {
  it("asks each kind's own table, and loads through the API", async () => {
    const { entries, failed } = await runRecordSearch("1042", kinds);
    expect(failed).toEqual([]);
    expect(entries.map((e) => e.to)).toEqual(["/vehicles/v1", "/trailers/t1", "/drivers/d1", "/loads/l1"]);
    expect(apiCalls).toEqual(["/api/dispatch/loads/search?q=1042"]);
    expect(reads.map((r) => r.table)).toEqual(["vehicles", "trailers", "drivers"]);
    // Twenty-five fetched, so the ranking — not the database's text order — chooses the five (D-SB10).
    for (const r of reads) expect(r.ops.find(([m]) => m === "limit")?.[1]).toEqual([25]);
  });

  it("searches the employed roster only, as the Drivers page lists it", async () => {
    await runRecordSearch("1042", kinds);
    const drivers = reads.find((r) => r.table === "drivers")!;
    expect(drivers.ops.find(([m]) => m === "in")?.[1]).toEqual(["status", ["active", "inactive", "on_leave", "terminated"]]);
  });

  it("says when a truck is not in service and when a driver is not active", async () => {
    const { entries } = await runRecordSearch("1042", kinds);
    expect(entries.find((e) => e.to === "/vehicles/v1")?.detail).toBe("2021 · Freightliner · Cascadia · Not in service");
    expect(entries.find((e) => e.to === "/drivers/d1")?.detail).toBe("1042 · On leave");
    expect(entries.find((e) => e.to === "/loads/l1")?.detail).toBe("ACME FOODS");
  });

  it("names a kind that failed and keeps the others' answers", async () => {
    failing.add("loads").add("trailers");
    const { entries, failed } = await runRecordSearch("1042", kinds);
    expect(failed).toEqual(["trailers", "loads"]);
    expect(entries.map((e) => e.to)).toEqual(["/vehicles/v1", "/drivers/d1"]);
  });
});

/** D-SB10: the unit typed is the first answer, whatever order the rows arrived in. */
describe("ranking and the kind word", () => {
  const truckRow = (id: string, unit_number: string) => ({ id, unit_number, year: null, make: null, model: null, status: "active" });

  it("puts the exact unit first, then units that start with it, then the rest", async () => {
    tableRows.vehicles = [truckRow("a", "1848"), truckRow("b", "8480"), truckRow("c", "848")];
    const { entries } = await runRecordSearch("848", kinds.filter((k) => k.kind === "truck"));
    expect(entries.map((e) => e.name)).toEqual(["848", "8480", "1848"]);
  });

  it("keeps five per kind after ranking, so an exact unit fetched sixth is not cut off", async () => {
    tableRows.vehicles = ["1848", "2848", "3848", "4848", "5848", "848"].map((u, i) => truckRow(`v${i}`, u));
    const { entries } = await runRecordSearch("848", kinds.filter((k) => k.kind === "truck"));
    expect(entries).toHaveLength(5);
    expect(entries[0]!.name).toBe("848");
  });

  it("ranks across kinds: an exact driver number comes before a truck that only contains it", async () => {
    tableRows.vehicles = [truckRow("v9", "10420")];
    tableRows.drivers = [{ id: "d1", full_name: "1042", employee_id: null, status: "active" }];
    const { entries } = await runRecordSearch("1042", kinds);
    expect(entries[0]!.to).toBe("/drivers/d1");
  });

  it("reads '848 truck' as a truck search for 848, and asks no other kind", async () => {
    await runRecordSearch("848 truck", kinds);
    expect(reads.map((r) => r.table)).toEqual(["vehicles"]);
    expect(apiCalls).toEqual([]);
    expect(reads[0]!.ops.find(([m]) => m === "or")?.[1]).toEqual(['unit_number.ilike."%848%",plate.ilike."%848%",vin.ilike."%848%"']);
  });
});

describe("withPlaces", () => {
  const place = (under: string) => ({ key: `place:${under}`, name: "Fuel log", to: "/fuel-log", icon: {} as never, section: "Fuel", under });

  it("lists pages under the record typed exactly and not under the others", async () => {
    tableRows.vehicles = [
      { id: "a", unit_number: "848", year: null, make: null, model: null, status: "active" },
      { id: "b", unit_number: "1848", year: null, make: null, model: null, status: "active" },
    ];
    const { found } = await runRecordSearch("848", kinds.filter((k) => k.kind === "truck"));
    const rows = withPlaces(found, (f) => [place(f.hit.name)]);
    expect(rows.map((r) => r.under ?? r.name)).toEqual(["848", "848", "1848"]);
  });

  it("lists pages under the only record found, even when it was not typed exactly", async () => {
    tableRows.drivers = [{ id: "d1", full_name: "Ana Petrovic", employee_id: null, status: "active" }];
    const { found } = await runRecordSearch("petro", kinds.filter((k) => k.kind === "driver"));
    expect(withPlaces(found, (f) => [place(f.hit.name)]).map((r) => r.key)).toEqual(["record:driver:d1", "place:Ana Petrovic"]);
  });
});
