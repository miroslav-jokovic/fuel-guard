import type { HazmatLoadStatus } from "./hazmatLifecycle.js";

/**
 * What the driver is told about the placards for a hazmat record (LOAD-WIZARD-PLAN W6d, D-LW7): "waiting for
 * dispatch to approve", "put these on the truck", or "sent back". Pure, from the record's STATUS and its latest run's
 * verdict — never from the run's `outcome` alone: a run flagged for a person stays `flagged` after the person clears
 * the record, so a screen keyed on the outcome would never tell the driver the placards were approved.
 *
 * Only an approved record (`cleared`) shows placards to put up. Before that the engine's answer is a proposal a
 * person has not checked (D-LW2.7), and a driver who placards from it is placarding from an unchecked read.
 *
 * The verdict is the engine's (`@hazmat/engine` `PlacardOutput`), read defensively: this package ships in the driver
 * bundle and does not depend on the engine.
 */
export type DriverPlacardView =
  | { kind: "analyzing" }
  | { kind: "waiting_approval" }
  | { kind: "sent_back" }
  | { kind: "approved"; placards: DriverPlacard[]; idNumbers: DriverIdNumber[]; marks: string[] }
  | { kind: "closed" };

export interface DriverPlacard {
  /** As printed on the placard: "FLAMMABLE", "EXPLOSIVES 1.4". */
  label: string;
}

export interface DriverIdNumber {
  idNumber: string;
  /** Where the number goes, in a driver's words. */
  where: string;
}

const ID_WHERE: Record<string, string> = {
  on_placard: "across the placard",
  orange_panel: "on an orange panel",
  white_square_on_point: "on a white square-on-point",
};

const MARK_LABELS: Record<string, string> = {
  MARINE_POLLUTANT: "Marine pollutant",
  LIMITED_QUANTITY: "Limited quantity",
  HOT: "HOT",
};

/** "EXPLOSIVES_1_4" → "EXPLOSIVES 1.4"; "POISON_INHALATION_HAZARD" → "POISON INHALATION HAZARD". */
export function placardLabel(name: string): string {
  const explosive = /^EXPLOSIVES_(\d)_(\d)$/.exec(name);
  if (explosive) return `EXPLOSIVES ${explosive[1]}.${explosive[2]}`;
  return name === "CLASS_9" ? "CLASS 9" : name.replace(/_/g, " ");
}

function arrayAt(o: unknown, key: string): Record<string, unknown>[] {
  const v = o && typeof o === "object" ? (o as Record<string, unknown>)[key] : undefined;
  return Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Record<string, unknown>[]) : [];
}

export function driverPlacardView(status: HazmatLoadStatus | string, verdict: unknown): DriverPlacardView {
  switch (status) {
    case "draft":
    case "submitted":
    case "extracting":
      return { kind: "analyzing" };
    case "needs_review":
      return { kind: "waiting_approval" };
    case "rejected":
      return { kind: "sent_back" };
    case "cleared":
      break;
    default:
      return { kind: "closed" };
  }
  const out = verdict && typeof verdict === "object" ? (verdict as Record<string, unknown>).placards : undefined;
  const placards = arrayAt(out, "required")
    .map((r) => r.placard)
    .filter((p): p is string => typeof p === "string")
    .map((p) => ({ label: placardLabel(p) }));
  const idNumbers = arrayAt(out, "idDisplays")
    .filter((d) => typeof d.idNumber === "string")
    .map((d) => ({ idNumber: d.idNumber as string, where: ID_WHERE[String(d.format)] ?? "on the truck" }));
  const marks = arrayAt(out, "marks").map((m) => MARK_LABELS[String(m.mark)] ?? String(m.mark));
  return { kind: "approved", placards, idNumbers, marks };
}
