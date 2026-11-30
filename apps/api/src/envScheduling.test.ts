import { describe, it, expect } from "vitest";
import { z } from "zod";
import { schedulingEnvFields } from "./envScheduling.js";

/**
 * PH-11 (PLATFORM-HARDENING-PROGRAM-PLAN): the API process runs schedulers only when told to. A service
 * that is never given the variable must run NOTHING — the failure is then a `missing` lane on
 * /api/version, not a second copy of every EFS poll and Samsara sync.
 */
const parse = (value?: string) => z.object(schedulingEnvFields).parse(value === undefined ? {} : { RUN_SCHEDULERS_IN_PROCESS: value });

describe("RUN_SCHEDULERS_IN_PROCESS", () => {
  it("is off when the variable is absent", () => {
    expect(parse().RUN_SCHEDULERS_IN_PROCESS).toBe(false);
  });

  it("is on only for the literal true, in any case, with stray spaces", () => {
    expect(parse("true").RUN_SCHEDULERS_IN_PROCESS).toBe(true);
    expect(parse(" TRUE ").RUN_SCHEDULERS_IN_PROCESS).toBe(true);
  });

  it("reads anything else — a typo, 1, yes, an empty value — as off", () => {
    for (const v of ["false", "1", "yes", "", "ture"]) expect([v, parse(v).RUN_SCHEDULERS_IN_PROCESS]).toEqual([v, false]);
  });
});
