import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";
import { readMemberRosterPhones } from "./memberRosterPhones.js";

/** Q-ORC21: the phone on a member's own driver row — where Settings may send a confirmation code, never an alert. */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";

describe("readMemberRosterPhones", () => {
  it("reads only this carrier's driver rows of the members asked for, in pages of 50", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        drivers: postgrestFixture([
          { org_id: ORG, user_id: "u-1", phone: "7085550101" },
          { org_id: OTHER, user_id: "u-2", phone: "7085550102" },
        ]),
      },
    });
    const ids = ["u-1", "u-2", "u-3", ...Array.from({ length: 60 }, (_, i) => `x-${i}`)];
    expect(await readMemberRosterPhones(rec.client, ORG, ids)).toEqual(new Map([["u-1", "7085550101"]]));
    expect(rec.forTable("drivers")).toHaveLength(2);
    // A driver row with no phone is never offered as a number to send a code to.
    expect(rec.forTable("drivers")[0]!.ops.some((o) => o.method === "not" && o.args[0] === "phone")).toBe(true);
    expectOrgScoped(rec, ORG);
  });
});
