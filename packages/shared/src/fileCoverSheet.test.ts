import { describe, expect, it } from "vitest";
import { formatCoverSheetPayload } from "./driverCoverSheet.js";
import { formatFileCoverSheetPayload, parseAnyCoverSheet, sameCoverSheetSubject, unitCoverSheetRequestSchema, UNIT_COVER_SHEETS_MAX } from "./fileCoverSheet.js";
import { parseTag } from "./tagContract.js";

const T = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const D = "3f2b9c1e-8d4a-4b6f-9e21-5c7a0d1e2f34";

describe("file cover sheets (UNIT-PAPER-INTAKE-PLAN D-UPI2)", () => {
  it("round-trips a truck's, a trailer's and the Company's sheet with its subject type", () => {
    for (const type of ["tractor", "trailer", "organization"] as const) {
      expect(parseAnyCoverSheet(formatFileCoverSheetPayload(type, T))).toEqual({ subjectType: type, id: T });
    }
  });

  it("still reads a driver sheet printed since PI1", () => {
    expect(parseAnyCoverSheet(formatCoverSheetPayload(D))).toEqual({ subjectType: "driver", id: D });
  });

  it("reads a payload in any case, and lower-cases the id", () => {
    expect(parseAnyCoverSheet(`silfile1:TRAILER:${T.toUpperCase()}`)).toEqual({ subjectType: "trailer", id: T });
  });

  it("refuses what is not one of our sheets: an unknown subject, a bad id, extra fields, a shop tag", () => {
    expect(parseAnyCoverSheet(`SILFILE1:load:${T}`)).toBeNull();
    expect(parseAnyCoverSheet(`SILFILE1:driver:${T}`)).toBeNull();
    expect(parseAnyCoverSheet("SILFILE1:tractor:789")).toBeNull();
    expect(parseAnyCoverSheet(`SILFILE1:tractor:${T}:x`)).toBeNull();
    expect(parseAnyCoverSheet("SIL1:VEH:7K3M9P")).toBeNull();
    expect(parseAnyCoverSheet("012345678905")).toBeNull();
  });

  it("is never mistaken for a shop tag", () => {
    expect(parseTag(formatFileCoverSheetPayload("tractor", T))).toBeNull();
  });

  it("refuses to print a sheet for a driver through the unit payload, or for a non-id", () => {
    expect(() => formatFileCoverSheetPayload("driver" as never, T)).toThrow();
    expect(() => formatFileCoverSheetPayload("tractor", "789")).toThrow();
  });

  it("compares subjects by type and id", () => {
    expect(sameCoverSheetSubject({ subjectType: "tractor", id: T }, { subjectType: "tractor", id: T })).toBe(true);
    expect(sameCoverSheetSubject({ subjectType: "tractor", id: T }, { subjectType: "trailer", id: T })).toBe(false);
    expect(sameCoverSheetSubject(null, null)).toBe(false);
  });
});

describe("unitCoverSheetRequestSchema", () => {
  it("takes trucks, trailers and the Company, and asks for at least one", () => {
    expect(unitCoverSheetRequestSchema.parse({ tractorIds: [T] })).toEqual({ tractorIds: [T], trailerIds: [], company: false });
    expect(unitCoverSheetRequestSchema.safeParse({ company: true }).success).toBe(true);
    expect(unitCoverSheetRequestSchema.safeParse({}).success).toBe(false);
  });

  it("refuses more sheets than one scan file holds", () => {
    const ids = Array.from({ length: UNIT_COVER_SHEETS_MAX / 2 + 1 }, () => T);
    expect(unitCoverSheetRequestSchema.safeParse({ tractorIds: ids, trailerIds: ids }).success).toBe(false);
  });
});
