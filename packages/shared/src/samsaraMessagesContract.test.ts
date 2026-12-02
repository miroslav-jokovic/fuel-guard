import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, modeCeilingForRisk } from "./capabilities/index.js";
import {
  SAMSARA_UNVERIFIED_AFTER_MS,
  parseSamsaraMessages,
  reconcileSamsaraSends,
  samsaraListedDedupKey,
  samsaraMessageDriverAction,
  type SamsaraListedMessage,
} from "./samsaraMessagesContract.js";

const T = 1_796_233_304_711;
const listed = (o: Partial<SamsaraListedMessage> = {}): SamsaraListedMessage => ({
  driverId: "55037182", text: "Truck 765 idling 20 min — please shut down if parked.", sentAtMs: T,
  sender: { type: "dispatch", name: "Silvicom 360" }, isRead: false, ...o,
});
const pending = (id: string, o: Partial<{ samsaraDriverId: string; text: string; sentAtMs: number }> = {}) => ({
  communicationId: id, samsaraDriverId: "55037182", text: "Truck 765 idling 20 min — please shut down if parked.", sentAtMs: T, ...o,
});

describe("samsara.message_driver", () => {
  it("is in the action registry", () => expect(ACTION_REGISTRY["samsara.message_driver"]).toBe(samsaraMessageDriverAction));
  it("may reach act (D-ORC21 idling pilot) but needs a person to confirm in confirm mode", () => {
    expect(modeCeilingForRisk(samsaraMessageDriverAction.risk)).toBe("act");
    expect(samsaraMessageDriverAction.approval).toBe("user_confirm");
  });
  it("refuses text over Samsara's 2,500 characters", () => {
    const r = samsaraMessageDriverAction.input.safeParse({ driverId: "11111111-1111-4111-8111-111111111111", text: "x".repeat(2501) });
    expect(r.success).toBe(false);
  });
});

describe("parseSamsaraMessages", () => {
  it("reads the measured shape and turns a numeric driver id into text", () => {
    const { messages, refused } = parseSamsaraMessages({ data: [{ driverId: 55037182, text: "hi", sentAtMs: T, sender: { type: "driver", name: "A" }, isRead: true }] });
    expect(refused).toBe(0);
    expect(messages[0]!.driverId).toBe("55037182");
  });
  it("counts and drops a malformed item instead of failing the page", () => {
    expect(parseSamsaraMessages({ data: [{ text: "no driver" }, listed()] })).toMatchObject({ refused: 1 });
  });
  it("an empty or odd body is no messages", () => expect(parseSamsaraMessages(null).messages).toEqual([]));
});

describe("reconcileSamsaraSends (D-ORC15)", () => {
  it("matches driver + text + time within 60 s", () => {
    const r = reconcileSamsaraSends([pending("a", { sentAtMs: T - 40_000 })], [listed()], T + 1000);
    expect(r.matched.map((m) => m.communicationId)).toEqual(["a"]);
  });
  it("ignores whitespace and line-ending differences Samsara may introduce", () => {
    const r = reconcileSamsaraSends([pending("a", { text: "line one\r\nline two " })], [listed({ text: "line one\nline two" })], T);
    expect(r.matched).toHaveLength(1);
  });
  it("does not match outside 60 s, another driver, other text, or a driver's own message", () => {
    const r = reconcileSamsaraSends([pending("a")], [
      listed({ sentAtMs: T + 61_000 }), listed({ driverId: "1" }), listed({ text: "other" }), listed({ sender: { type: "driver", name: "x" } }),
    ], T + 1000);
    expect(r.matched).toHaveLength(0);
    expect(r.waiting).toEqual(["a"]);
  });
  it("two identical sends pair with two listed messages by nearest time, each used once", () => {
    const r = reconcileSamsaraSends(
      [pending("first", { sentAtMs: T }), pending("second", { sentAtMs: T + 20_000 })],
      [listed({ sentAtMs: T + 21_000 }), listed({ sentAtMs: T + 1_000 })], T + 30_000);
    expect(Object.fromEntries(r.matched.map((m) => [m.communicationId, m.message.sentAtMs]))).toEqual({ first: T + 1_000, second: T + 21_000 });
  });
  it("one listed message never satisfies two sends", () => {
    const r = reconcileSamsaraSends([pending("a"), pending("b", { sentAtMs: T + 5_000 })], [listed()], T + 1_000);
    expect(r.matched).toHaveLength(1);
    expect(r.waiting).toHaveLength(1);
  });
  it("unmatched after ten minutes is unverified (and never a re-send — the function only reports)", () => {
    const r = reconcileSamsaraSends([pending("a")], [], T + SAMSARA_UNVERIFIED_AFTER_MS + 1);
    expect(r.unverified).toEqual(["a"]);
  });
});

it("a listed message's dedup key separates the two directions", () => {
  expect(samsaraListedDedupKey(listed())).toBe(`samsara:55037182:${T}:out`);
  expect(samsaraListedDedupKey(listed({ sender: { type: "driver", name: "x" } }))).toBe(`samsara:55037182:${T}:in`);
});
