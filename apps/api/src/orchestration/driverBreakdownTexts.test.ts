import { describe, expect, it, vi } from "vitest";
import { REPAIRS_POLICY } from "@silvicom/shared";
import { BREAKDOWN_TEXT_NO_TRUCK_REPLY, openDriverBreakdownTexts, type DriverBreakdownTextDeps } from "./driverBreakdownTexts.js";

/**
 * D-RW83 slice 2: a driver's BREAKDOWN text reaches their truck's ONE case and is answered once. What it can get
 * wrong: open a case with Breakdowns off, guess a unit for a driver the roster gives none, store the words on the case,
 * answer a re-delivered text twice, or stop on one carrier's refusal. Ids are invented.
 */
const ORG = "11111111-1111-4111-8111-111111111111";
const ORG2 = "33333333-3333-4333-8333-333333333333";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const TRUCK = { id: "44444444-4444-4444-8444-444444444444", unitNumber: "1207" };
const AT = new Date("2026-12-11T15:30:00Z");
const row = (orgId = ORG) => ({ orgId, driverId: DRIVER, communicationId: `comm-${orgId.slice(0, 2)}` });

function deps(o: Partial<{ on: boolean; truck: typeof TRUCK | null; door: { id: string; created: boolean; recorded: boolean } | { status: number; code: string; message: string } }> = {}) {
  const d = {
    roadrepairOn: vi.fn(async () => o.on ?? true),
    readDriverTruck: vi.fn(async () => (o.truck === undefined ? TRUCK : o.truck)),
    openFromSignal: vi.fn(async () => o.door ?? { id: "case-1", created: true, recorded: true }),
    reply: vi.fn(async () => true),
  } satisfies DriverBreakdownTextDeps;
  return d;
}

describe("openDriverBreakdownTexts (D-RW83 slice 2)", () => {
  it("opens the driver's truck's case as policy:repairs from driver_reply, with the ledger row as the signal, and answers once", async () => {
    const d = deps();
    const r = await openDriverBreakdownTexts([row()], AT, d);
    expect(r).toMatchObject({ opened: 1, added: 0, answered: true });
    expect(d.openFromSignal).toHaveBeenCalledWith(ORG, {
      unit_kind: "truck", vehicle_id: TRUCK.id, opened_from: "driver_reply",
      signal: { source_kind: "communication", source_id: "comm-11", at: AT.toISOString(), facts: { channel: "sms" } },
    });
    expect(JSON.stringify(d.openFromSignal.mock.calls)).not.toMatch(/won|start|breakdown/i);
    expect(d.reply).toHaveBeenCalledTimes(1);
    expect(d.reply).toHaveBeenCalledWith("Got it. The office has your breakdown report for truck 1207.");
    expect(REPAIRS_POLICY).toBe("policy:repairs");
  });

  it("an open case gets the signal and the driver is still answered; a re-delivered text (door wrote nothing) is not answered again", async () => {
    const added = deps({ door: { id: "case-1", created: false, recorded: true } });
    expect(await openDriverBreakdownTexts([row()], AT, added)).toMatchObject({ added: 1, answered: true });

    const replay = deps({ door: { id: "case-1", created: false, recorded: false } });
    expect(await openDriverBreakdownTexts([row()], AT, replay)).toMatchObject({ unchanged: 1, answered: false });
    expect(replay.reply).not.toHaveBeenCalled();
  });

  it("Breakdowns off: nothing read, nothing opened, nothing answered", async () => {
    const d = deps({ on: false });
    expect(await openDriverBreakdownTexts([row()], AT, d)).toMatchObject({ off: 1, answered: false });
    expect(d.readDriverTruck).not.toHaveBeenCalled();
    expect(d.openFromSignal).not.toHaveBeenCalled();
    expect(d.reply).not.toHaveBeenCalled();
  });

  it("no truck on the roster: no case, no guessed unit, and the driver is told to call their dispatcher", async () => {
    const d = deps({ truck: null });
    expect(await openDriverBreakdownTexts([row()], AT, d)).toMatchObject({ noTruck: 1, answered: true });
    expect(d.openFromSignal).not.toHaveBeenCalled();
    expect(d.reply).toHaveBeenCalledWith(BREAKDOWN_TEXT_NO_TRUCK_REPLY);
  });

  it("one carrier's refusal does not stop the next, and the answer names the truck that was told", async () => {
    const d = deps();
    d.openFromSignal
      .mockResolvedValueOnce({ status: 404, code: "not_found", message: "gone" })
      .mockResolvedValueOnce({ id: "case-2", created: true, recorded: true });
    const r = await openDriverBreakdownTexts([row(ORG), row(ORG2)], AT, d);
    expect(r).toMatchObject({ refused: 1, opened: 1, answered: true });
    expect(d.reply).toHaveBeenCalledTimes(1);
  });
});
