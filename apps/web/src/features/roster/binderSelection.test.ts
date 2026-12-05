import { describe, expect, it } from "vitest";
import { DQ_EXPORT_MAX_DRIVERS } from "@silvicom/shared";
import { overBinderLimit } from "./binderSelection";

const ids = (n: number) => new Set(Array.from({ length: n }, (_, i) => `d${i}`));

describe("overBinderLimit (DQ-INTO-DRIVERS-PLAN DD2; ORC-CN1c)", () => {
  it("lets a binder take exactly its limit, and turns it off one past", () => {
    expect(overBinderLimit(ids(DQ_EXPORT_MAX_DRIVERS))).toBe(false);
    expect(overBinderLimit(ids(DQ_EXPORT_MAX_DRIVERS + 1))).toBe(true);
  });
});
