import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { APPLICATION_PARTS, isApplicationPart, linkOpensPart, linkWasSent, permissionsNeedPartOne } from "@silvicom/shared";

/**
 * `APPLICATION_PARTS` (packages/shared/src/applicationParts.ts) and 0671's CHECK on
 * `application_invitations.requested_parts` move together or not at all — `adsSchemaParity.test.ts`'s
 * pattern, and here for its reason: packages/shared is also built for React Native and cannot read a file.
 * It reads the LAST such CHECK across the migrations, which is the one the database enforces.
 */
const DIR = fileURLToPath(new URL("../../../../../supabase/migrations/", import.meta.url));
const SQL = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(DIR + f, "utf8"));

function lastCheckedParts(): string[] {
  let last: string | undefined;
  for (const file of SQL) {
    for (const m of file.matchAll(/requested_parts <@ array\[([^\]]+)\]/g)) last = m[1];
  }
  return [...(last ?? "").matchAll(/'([a-z0-9_]+)'/g)].map((x) => x[1]!).sort();
}

describe("APPLICATION_PARTS ↔ 0671's CHECK (D-AS9)", () => {
  it("lists exactly the parts the database accepts", () => {
    expect(lastCheckedParts()).toEqual([...APPLICATION_PARTS].sort());
  });
});

describe("applicationParts", () => {
  it("knows its own words and nothing else", () => {
    expect(isApplicationPart("permissions")).toBe(true);
    expect(isApplicationPart("mvr")).toBe(false);
  });

  it("a full link (NULL) opens every part and counts as sent", () => {
    for (const p of APPLICATION_PARTS) expect(linkOpensPart(null, p)).toBe(true);
    expect(linkWasSent(null)).toBe(true);
  });

  it("a row read without the column is a full link, never a throw", () => {
    expect(linkWasSent(undefined)).toBe(true);
    expect(linkOpensPart(undefined, "documents")).toBe(true);
  });

  it("an added-only link ([]) opens nothing and was not sent", () => {
    expect(linkOpensPart([], "part1")).toBe(false);
    expect(linkWasSent([])).toBe(false);
  });

  it("a chosen link opens only its parts", () => {
    expect(linkOpensPart(["documents"], "documents")).toBe(true);
    expect(linkOpensPart(["documents"], "permissions")).toBe(false);
    expect(linkWasSent(["documents"])).toBe(true);
  });
});

describe("permissionsNeedPartOne (AS-2)", () => {
  it("refuses the permissions alone while Part 1 is unfinished, and nothing else", () => {
    expect(permissionsNeedPartOne(["permissions"], { partOneFinished: false })).toBe(true);
    expect(permissionsNeedPartOne(["permissions"], { partOneFinished: true })).toBe(false);
    expect(permissionsNeedPartOne(["part1", "permissions"], { partOneFinished: false })).toBe(false);
    expect(permissionsNeedPartOne(["permissions"], { partOneFinished: false, alreadyRequested: ["part1"] })).toBe(false);
    expect(permissionsNeedPartOne(["documents"], { partOneFinished: false })).toBe(false);
  });
});
