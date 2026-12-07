import type { RepairWorkOrderDto } from "@silvicom/shared";

/**
 * How a 360 repair work order is named on the Open work orders page and in its drawer (RW-W2). One place, so
 * the table row and the drawer title never say the same order two ways.
 */

/** "Truck 702", "Trailer 5310"; a unit the roster no longer names keeps its kind. */
export function repairUnitLabel(o: Pick<RepairWorkOrderDto, "unit">): string {
  const kind = o.unit.kind === "truck" ? "Truck" : "Trailer";
  return o.unit.number ? `${kind} ${o.unit.number}` : `${kind} (not on the roster)`;
}

/** Where the work is done: our own shop, a named FleetPal store, or not decided yet. */
export function repairPlaceLabel(o: Pick<RepairWorkOrderDto, "workPlace" | "vendorPlace" | "fleetpalVendorLocationId">): string {
  if (o.workPlace === "own_shop") return "Our shop";
  if (o.workPlace !== "vendor") return "Not chosen yet";
  const p = o.vendorPlace;
  if (!p) return "A FleetPal shop no longer on the list";
  const name = p.name ?? p.vendorName ?? "FleetPal shop";
  const town = [p.city, p.state].filter(Boolean).join(", ");
  return town ? `${name} · ${town}` : name;
}

/** Who drafted it and from what: a worker from a bill or a breakdown, or a person by hand. */
export function repairSourceLabel(o: Pick<RepairWorkOrderDto, "source" | "draftedBy">): string {
  const from = o.source === "bill" ? "A repair bill" : o.source === "case" ? "A breakdown" : "Entered by hand";
  if (o.draftedBy.kind === "run") return `${from} · drafted automatically`;
  return o.draftedBy.name ? `${from} · ${o.draftedBy.name}` : from;
}
