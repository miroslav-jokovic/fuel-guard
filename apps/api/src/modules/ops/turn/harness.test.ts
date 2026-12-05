import { describe, expect, it } from "vitest";
import { OPS_MESSAGE_MAX, type OpsFact } from "@silvicom/shared";
import { frameMessage } from "./harness.js";

// D-ORC70 / D-ORC112 B9: the frame judged on the model's own words AND on the filled text. A slot's value can come
// from outside (Samsara's geocoder fills an idling {place}), so a link inside it must fail the frame too.

const slots = [{ name: "place", fromFact: "vehicle_now.place" }, { name: "minutes", fromFact: "vehicle_now.idle_minutes" }];
const fact = (id: string, value: string | number): OpsFact => ({ id, text: `${id}: ${value}`, observedAt: "2026-12-04T12:00:00Z", source: id.split(".")[0]!, value });
const facts = (place: string) => new Map([["vehicle_now.place", fact("vehicle_now.place", place)], ["vehicle_now.idle_minutes", fact("vehicle_now.idle_minutes", 34)]]);

describe("frameMessage (D-ORC70, D-ORC112 B9)", () => {
  it("fills slots, and lets a figure in a slot's value through", () => {
    expect(frameMessage("Idling {minutes} min near {place}.", slots, facts("100 Example Rd, Testville"))).toEqual({ ok: true, text: "Idling 34 min near 100 Example Rd, Testville." });
  });

  it("refuses a link that arrives in a slot's value, not only in the model's own words", () => {
    const out = frameMessage("Near {place}.", slots, facts("Example Rd example.com"));
    expect(out).toEqual({ ok: false, why: "A slot's value carries a link; that slot cannot be used in this message." });
  });

  it("tells a slot NOT read apart from one read and unknown, so the model leaves an unknown slot out instead of re-reading", () => {
    expect(frameMessage("Near {place}.", slots, new Map())).toEqual({ ok: false, why: "{place} needs vehicle_now.place; read vehicle_now first." });
    const unknown = new Map([["vehicle_now.place", { ...fact("vehicle_now.place", "x"), value: null }]]);
    expect(frameMessage("Near {place}.", slots, unknown)).toEqual({ ok: false, why: "{place} is unknown for this problem (vehicle_now.place is empty); write the message without {place}." });
  });

  it("refuses a filled text over the limit", () => {
    const out = frameMessage("Near {place}.", slots, facts("x".repeat(OPS_MESSAGE_MAX)));
    expect(out.ok).toBe(false);
  });
});
