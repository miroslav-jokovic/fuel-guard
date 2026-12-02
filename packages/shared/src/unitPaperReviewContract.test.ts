import { describe, expect, it } from "vitest";
import { compliancePaperBatchSchema } from "./compliancePaperContract.js";
import {
  groupUnitPapers,
  proposeFromRead,
  unitPaperAcceptSchema,
  unitPaperItemKey,
  type UnitPaperGroupInput,
} from "./unitPaperReviewContract.js";

const batch = (papers: Array<Record<string, unknown>>) => compliancePaperBatchSchema.parse({ papers });

describe("unitPaperItemKey", () => {
  it("reads the item from the catalogue: a cab card and a registration prove one item", () => {
    expect(unitPaperItemKey("irp")).toBe(unitPaperItemKey("registration"));
    expect(unitPaperItemKey("annual_inspection")).toBe("annual_inspection");
  });
});

describe("proposeFromRead", () => {
  it("dates an annual twelve months from the inspection, never from a printed expiry", () => {
    const p = proposeFromRead("annual_inspection", batch([{ kind: "annual_inspection", issuedOn: "03/15/2025", expiresOn: "12/31/2099" }]));
    expect(p).toEqual({ kind: "annual_inspection", issuedOn: "2025-03-15", expiresOn: "2026-03-15", readKind: null });
  });

  it("takes a registration's printed expiry", () => {
    const p = proposeFromRead("registration", batch([{ kind: "registration", issuedOn: "Jan 5, 2026", expiresOn: "12/31/2026" }]));
    expect(p.expiresOn).toBe("2026-12-31");
    expect(p.issuedOn).toBe("2026-01-05");
  });

  it("proposes the reader's kind when it is the same item — a cab card filed as a registration", () => {
    const p = proposeFromRead("registration", batch([{ kind: "irp", issuedOn: "2026-02-01", expiresOn: "2027-01-31" }]));
    expect(p.kind).toBe("irp");
    expect(p.readKind).toBe("irp");
  });

  it("proposes nothing when the reader found only another item's paper — a person moves it", () => {
    const p = proposeFromRead("annual_inspection", batch([{ kind: "registration", issuedOn: "2026-02-01", expiresOn: "2027-01-31" }]));
    expect(p.issuedOn).toBeNull();
    expect(p.expiresOn).toBeNull();
    expect(p.readKind).toBe("registration");
  });

  it("accepts a single paper the reader could not name as the filed kind", () => {
    const p = proposeFromRead("annual_inspection", batch([{ kind: null, issuedOn: "2025-09-15" }]));
    expect(p.issuedOn).toBe("2025-09-15");
    expect(p.expiresOn).toBe("2026-09-15");
  });

  it("proposes nothing from no read", () => {
    expect(proposeFromRead("irp", null)).toEqual({ kind: "irp", issuedOn: null, expiresOn: null, readKind: null });
  });
});

describe("groupUnitPapers", () => {
  const T = "truck-1";
  const row = (id: string, kind: "annual_inspection" | "registration" | "irp", issuedOn: string | null, expiresOn: string | null, read: "pending" | "done" = "done"): UnitPaperGroupInput =>
    ({ id, subjectId: T, read, proposal: { kind, issuedOn, expiresOn, readKind: null } });

  it("the newest paper whose expiry equals McLeod's agrees", () => {
    const g = groupUnitPapers([row("a", "annual_inspection", "2025-10-01", "2026-10-01")], new Map(), new Map([[`${T}:annual_inspection`, "2026-10-01"]]));
    expect(g.get("a")).toBe("agree");
  });

  it("a different McLeod date, or none, is a disagreement for a person", () => {
    const g1 = groupUnitPapers([row("a", "annual_inspection", "2025-10-01", "2026-10-01")], new Map(), new Map([[`${T}:annual_inspection`, "2026-10-02"]]));
    const g2 = groupUnitPapers([row("a", "annual_inspection", "2025-10-01", "2026-10-01")], new Map(), new Map());
    expect(g1.get("a")).toBe("disagree");
    expect(g2.get("a")).toBe("disagree");
  });

  it("an older paper is history, whatever McLeod says — McLeod only knows the latest", () => {
    const g = groupUnitPapers(
      [row("old", "irp", "2024-02-01", "2025-01-31"), row("new", "registration", "2026-02-01", "2027-01-31")],
      new Map(),
      new Map([[`${T}:registration`, "2025-01-31"]]),
    );
    expect(g.get("old")).toBe("history");
    expect(g.get("new")).toBe("disagree");
  });

  it("a paper older than the unit's current record (a 360 inspection) is history", () => {
    const g = groupUnitPapers([row("a", "annual_inspection", "2025-09-15", "2026-09-15")], new Map([[`${T}:annual_inspection`, "2026-10-01"]]), new Map([[`${T}:annual_inspection`, "2026-09-15"]]));
    expect(g.get("a")).toBe("history");
  });

  it("a tie is not older", () => {
    const g = groupUnitPapers([row("a", "annual_inspection", "2025-10-01", "2026-10-01")], new Map([[`${T}:annual_inspection`, "2025-10-01"]]), new Map([[`${T}:annual_inspection`, "2026-10-01"]]));
    expect(g.get("a")).toBe("agree");
  });

  it("an unfinished read is reading; a finished one with no date is unread, and cannot outrank anybody", () => {
    const g = groupUnitPapers(
      [row("p", "annual_inspection", null, null, "pending"), row("u", "annual_inspection", null, null), row("a", "annual_inspection", "2025-10-01", "2026-10-01")],
      new Map(),
      new Map([[`${T}:annual_inspection`, "2026-10-01"]]),
    );
    expect(g.get("p")).toBe("reading");
    expect(g.get("u")).toBe("unread");
    expect(g.get("a")).toBe("agree");
  });
});

describe("unitPaperAcceptSchema", () => {
  it("refuses an empty list and an undated item", () => {
    expect(unitPaperAcceptSchema.safeParse({ items: [] }).success).toBe(false);
    expect(unitPaperAcceptSchema.safeParse({ items: [{ id: "00000000-0000-4000-8000-000000000000", kind: "irp", issuedOn: "", expiresOn: "2027-01-01" }] }).success).toBe(false);
  });
  it("defaults bulk to false", () => {
    const r = unitPaperAcceptSchema.parse({ items: [{ id: "00000000-0000-4000-8000-000000000000", kind: "irp", issuedOn: "2026-01-01", expiresOn: "2027-01-01" }] });
    expect(r.bulk).toBe(false);
  });
});
