import { describe, expect, it } from "vitest";
import { partChoices, sendRefusal } from "@/features/recruitment/useSendApplicationParts";

const inv = (over: Record<string, unknown> = {}) => ({
  requested_parts: [] as string[] | null, intake_completed_at: null as string | null, releases_completed_at: null as string | null, ...over,
});

describe("partChoices (AS-4)", () => {
  it("an applicant only added has nothing sent and nothing done", () => {
    expect(partChoices(inv())).toEqual([
      { part: "part1", alreadySent: false, done: false },
      { part: "permissions", alreadySent: false, done: false },
      { part: "documents", alreadySent: false, done: false },
      { part: "application", alreadySent: false, done: false },
    ]);
  });

  it("reads done from the stamps the checklist reads — including the office's paper permissions (AS-0)", () => {
    const c = partChoices(inv({ intake_completed_at: "x", releases_completed_at: "y" }));
    expect(c.map((p) => p.done)).toEqual([true, true, false, false]);
  });

  it("a full link has sent everything; a chosen link only its own", () => {
    expect(partChoices(inv({ requested_parts: null })).filter((p) => p.part !== "application").every((p) => p.alreadySent)).toBe(true);
    expect(partChoices(inv({ requested_parts: ["documents"] })).map((p) => p.alreadySent)).toEqual([false, false, true, false]);
  });
});

describe("the application form on the same panel (owner 2026-12-01)", () => {
  it("is sent from its own stamp, and done once filed online or on paper", () => {
    const form = (over: Record<string, unknown>) => partChoices(inv(over)).find((p) => p.part === "application");
    expect(form({ application_sent_at: "x" })).toEqual({ part: "application", alreadySent: true, done: false });
    expect(form({ submitted_at: "x" })?.done).toBe(true);
    expect(form({ paper_application_recorded_at: "x" })?.done).toBe(true);
  });

  it("never holds the permissions for Part 1 when the form goes with them — its link opens Part 1 too", () => {
    expect(sendRefusal(["permissions", "application"], inv())).toBeNull();
    expect(sendRefusal(["application"], inv())).toBeNull();
  });
});

describe("sendRefusal (AS-4)", () => {
  it("holds an empty choice, and the permissions alone before Part 1 — the server's own rule", () => {
    expect(sendRefusal([], inv())).toMatch(/at least one/);
    expect(sendRefusal(["permissions"], inv())).toMatch(/after Part 1/);
    expect(sendRefusal(["part1", "permissions"], inv())).toBeNull();
    expect(sendRefusal(["permissions"], inv({ intake_completed_at: "x" }))).toBeNull();
    expect(sendRefusal(["documents"], inv())).toBeNull();
  });
});
