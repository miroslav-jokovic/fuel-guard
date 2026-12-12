import { describe, expect, it } from "vitest";
import { driverMessageCategory, frameDriverText } from "../../driverMessagingContract.js";
import {
  REPAIRS_CHECKBACK_TEMPLATE,
  repairsCheckbackAnswer,
  repairsCheckbackPlaybook,
  repairsCheckbackResolved,
  repairsCheckbackStep,
  repairsCheckbackText,
  type RepairsCheckbackFacts,
} from "./repairsCheckback.js";

// RW-R5 slice 2 (D-RW85, owner's text O12). Fixtures invented.
const CLOSED = "2026-12-10T15:00:00.000Z";
const DAY = 24 * 60 * 60_000;
const after = (ms: number) => new Date(Date.parse(CLOSED) + ms).toISOString();
const facts = (o: Partial<RepairsCheckbackFacts> & { caseOver?: Partial<RepairsCheckbackFacts["case"]> } = {}): RepairsCheckbackFacts => ({
  at: after(DAY + 60_000),
  sentAt: null,
  reply: null,
  truck: { unitNumber: "512", driverId: "drv-1", samsaraId: "sam-512" },
  ...o,
  case: { found: true, status: "closed", closeReason: "repaired_in_shop", closedAt: CLOSED, version: 4, unitKind: "truck", vehicleId: "veh-1", ...o.caseOver },
});
const gate = (f: RepairsCheckbackFacts) => repairsCheckbackPlaybook.gate(f);

describe("the check-back text (O12)", () => {
  it("is the owner's words with the truck filled in; the line adds only its STOP sentence for Silvicom", () => {
    expect(repairsCheckbackText("512")).toBe("Silvicom: truck 512 was repaired at the shop yesterday. Is it running right? Reply YES or NO.");
    expect(frameDriverText("Silvicom", repairsCheckbackText("512"))).toBe(
      "Silvicom: truck 512 was repaired at the shop yesterday. Is it running right? Reply YES or NO. Reply STOP to end.",
    );
  });

  it("is categorised maintenance, so a driver's maintenance opt-out stops it (D-ORC37)", () => {
    expect(driverMessageCategory(REPAIRS_CHECKBACK_TEMPLATE)).toBe("maintenance");
  });
});

describe("repairsCheckbackAnswer — D-RW85's exact YES / NO", () => {
  it("YES or NO alone, any case, a closing . or ! allowed", () => {
    for (const y of ["YES", "yes", " Yes ", "yes.", "YES!"]) expect(repairsCheckbackAnswer(y)).toBe("yes");
    for (const n of ["NO", "no", "No.", " no! "]) expect(repairsCheckbackAnswer(n)).toBe("no");
  });

  it("⚠ anything more than the word is a person's to read — never guessed", () => {
    for (const o of ["Yes it's fine but the light came back", "Y", "N", "nope", "yeah", "", "STOP?", "no yes"]) expect(repairsCheckbackAnswer(o)).toBe("other");
  });
});

describe("the gate and the end of a run", () => {
  it("a day after the close, with a driver on the truck: ask", () => {
    const f = facts();
    expect(gate(f)).toEqual({ act: true });
    expect(repairsCheckbackStep(f)).toBe("send");
    expect(repairsCheckbackResolved(f)).toBeNull();
  });

  it("less than a day: wait; nobody on the truck, or a trailer: never asked", () => {
    expect(gate(facts({ at: after(DAY - 60_000) }))).toEqual({ hold: "too_early" });
    expect(gate(facts({ truck: { unitNumber: "512", driverId: null, samsaraId: "sam-512" } }))).toEqual({ hold: "no_driver" });
    expect(gate(facts({ truck: null }))).toEqual({ hold: "no_driver" });
    expect(gate(facts({ caseOver: { unitKind: "trailer", vehicleId: null } }))).toEqual({ hold: "not_a_truck" });
  });

  it("sent, no answer yet: wait; no answer in 24 hours: ends quietly (GRAY)", () => {
    const sent = after(DAY + 60_000);
    expect(gate(facts({ sentAt: sent }))).toEqual({ hold: "awaiting_reply" });
    expect(repairsCheckbackResolved(facts({ sentAt: sent, at: new Date(Date.parse(sent) + DAY - 60_000).toISOString() }))).toBeNull();
    expect(repairsCheckbackResolved(facts({ sentAt: sent, at: new Date(Date.parse(sent) + DAY).toISOString() }))).toBe("not_a_problem");
  });

  it("YES ends GREEN with the case still closed", () => {
    expect(repairsCheckbackResolved(facts({ sentAt: after(DAY), reply: { body: "yes", at: after(DAY + 5 * 60_000) } }))).toBe("fixed");
  });

  it("NO reopens; once the case is open again the run ends GREEN", () => {
    const no = facts({ sentAt: after(DAY), reply: { body: "No", at: after(DAY + 5 * 60_000) } });
    expect(repairsCheckbackResolved(no)).toBeNull();
    expect(gate(no)).toEqual({ act: true });
    expect(repairsCheckbackStep(no)).toBe("reopen");
    expect(repairsCheckbackResolved({ ...no, case: { ...no.case, status: "open", closeReason: null, closedAt: null } })).toBe("fixed");
  });

  it("any other answer goes to a person — and only when the desk can key the truck (0653)", () => {
    const other = facts({ sentAt: after(DAY), reply: { body: "it's pulling left", at: after(DAY + 5 * 60_000) } });
    expect(repairsCheckbackResolved(other)).toBeNull();
    expect(gate(other)).toEqual({ act: true });
    expect(repairsCheckbackStep(other)).toBe("hand_off");
    expect(gate({ ...other, truck: { unitNumber: "512", driverId: "drv-1", samsaraId: null } })).toEqual({ hold: "unit_not_on_desk" });
  });

  it("⚠ only while still closed repaired_in_shop, and only within 7 days of the close (D-RW85)", () => {
    expect(repairsCheckbackResolved(facts({ caseOver: { status: "open", closeReason: null } }))).toBe("not_a_problem");
    expect(repairsCheckbackResolved(facts({ caseOver: { closeReason: "repaired_on_road" } }))).toBe("not_a_problem");
    expect(repairsCheckbackResolved(facts({ caseOver: { found: false } }))).toBe("not_a_problem");
    expect(repairsCheckbackResolved(facts({ at: after(7 * DAY + 60_000) }))).toBe("not_a_problem");
    expect(repairsCheckbackResolved(facts({ at: after(7 * DAY - 60_000) }))).toBeNull();
  });

  it("declares exactly its three acts, three cycles, and the two holds it asks again", () => {
    expect(repairsCheckbackPlaybook.actions).toEqual(["messaging.notify_driver", "roadrepair.reopen", "followups.open_case"]);
    expect(repairsCheckbackPlaybook.maxAttempts).toBe(3);
    expect(repairsCheckbackPlaybook.recheckHolds).toEqual(["too_early", "awaiting_reply"]);
  });
});
