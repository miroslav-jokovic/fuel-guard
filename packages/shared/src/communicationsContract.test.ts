import { describe, expect, it } from "vitest";
import {
  COMMUNICATION_EVENT_KINDS,
  communicationEventInputSchema,
  communicationInputSchema,
  communicationStatus,
  type CommunicationEventKind,
} from "./communicationsContract.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";

const base = {
  orgId: ORG,
  channel: "sms",
  direction: "outbound",
  counterpartKind: "driver",
  driverId: DRIVER,
  body: "Truck 765 has idled 20 minutes. Please shut down if parked.",
  dedupKey: "sms_outbox:33333333-3333-4333-8333-333333333333",
  authorKind: "policy",
  authorRef: "policy:idling",
  firstEvent: "queued",
} as const;

describe("communicationInputSchema", () => {
  it("accepts a driver SMS and defaults every optional link to null", () => {
    const r = communicationInputSchema.parse(base);
    expect(r.caseId).toBeNull();
    expect(r.templateKey).toBeNull();
    expect(r.inReplyTo).toBeNull();
  });

  it("refuses a driver counterpart without its driver", () => {
    expect(communicationInputSchema.safeParse({ ...base, driverId: null }).success).toBe(false);
  });

  it("refuses a driver counterpart that also names counterpartId (the merge moves one column)", () => {
    expect(communicationInputSchema.safeParse({ ...base, counterpartId: DRIVER }).success).toBe(false);
  });

  it("refuses a user counterpart without its id, and accepts one with it beside the driver", () => {
    expect(communicationInputSchema.safeParse({ ...base, channel: "push", counterpartKind: "user" }).success).toBe(false);
    expect(communicationInputSchema.safeParse({ ...base, channel: "push", counterpartKind: "user", counterpartId: DRIVER }).success).toBe(true);
  });

  it("refuses an address counterpart without the address", () => {
    expect(communicationInputSchema.safeParse({ ...base, counterpartKind: "address", counterpartId: null, driverId: null }).success).toBe(false);
  });

  it("accepts an address counterpart that carries the address", () => {
    const r = communicationInputSchema.safeParse({
      ...base, counterpartKind: "address", counterpartId: null, driverId: null, counterpartAddress: "+13125550100",
    });
    expect(r.success).toBe(true);
  });

  it("refuses an outbound message born replied", () => {
    expect(communicationInputSchema.safeParse({ ...base, firstEvent: "replied" }).success).toBe(false);
  });

  it("refuses a template version without its key", () => {
    expect(communicationInputSchema.safeParse({ ...base, templateVersion: 2 }).success).toBe(false);
  });

  it("refuses a dedup key that is not <transport>:<id>", () => {
    expect(communicationInputSchema.safeParse({ ...base, dedupKey: "just-an-id" }).success).toBe(false);
    expect(communicationInputSchema.safeParse({ ...base, dedupKey: "run:abc:notify:1" }).success).toBe(true);
  });
});

describe("communicationEventInputSchema", () => {
  it("needs an event key so a poller records a fact once", () => {
    const ev = { orgId: ORG, communicationId: DRIVER, kind: "read" };
    expect(communicationEventInputSchema.safeParse(ev).success).toBe(false);
    expect(communicationEventInputSchema.safeParse({ ...ev, eventKey: "samsara:read" }).success).toBe(true);
  });
});

describe("communicationStatus", () => {
  const of = (...kinds: CommunicationEventKind[]) => communicationStatus(kinds.map((kind) => ({ kind })));

  it("is unknown with no events", () => expect(of()).toBe("unknown"));
  it("is the furthest progress, whatever order the events arrived in", () => {
    expect(of("read", "sent")).toBe("read");
    expect(of("queued", "sent", "delivered")).toBe("delivered");
    expect(of("sent", "replied", "read")).toBe("replied");
  });
  it("a failure before delivery is failed", () => expect(of("queued", "sent", "failed")).toBe("failed"));
  it("a late failure receipt never overrides a read", () => expect(of("sent", "read", "failed")).toBe("read"));
  it("opted out wins over everything", () => expect(of("sent", "read", "replied", "opted_out")).toBe("opted_out"));
  it("every event kind maps to a status", () => {
    for (const k of COMMUNICATION_EVENT_KINDS) expect(of(k)).toBe(k);
  });
});
