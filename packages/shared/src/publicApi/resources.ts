import type { z } from "zod";
import type { AppSection } from "../auth.js";
import type { ModuleKey } from "../entitlements.js";
import { v1DriverSchema } from "./drivers.js";
import { v1TrailerSchema, v1TruckSchema } from "./equipment.js";
import { v1FuelTransactionSchema } from "./fuel.js";
import { v1LoadSchema, v1LoadStopSchema } from "./loads.js";
import { v1DispatchLoadRequestSchema, v1LoadDispatchSchema } from "./loadDispatch.js";

/**
 * The `/v1` catalogue: every resource the Stable tier serves (INTEGRATION-API-PLAN D-API13, API-4).
 *
 * The ONE list both readers derive from: the API router mounts a list route per entry, gated by the
 * entry's section at `view`, and the OpenAPI generator writes one path per entry. A test walks the
 * real app and fails when a `/v1` route exists that is not here, or the other way round, so the
 * published spec cannot describe an API we do not serve.
 *
 * `section` is the permission matrix's section, the same one the web page for that data checks. A
 * token whose grid does not tick it is refused with 403 (`requireSection`), exactly as on `/api`.
 * `module`, when set, is the per-carrier switch the page's own router checks (`requireModule`): a carrier
 * without Dispatch has no loads to serve, on `/api` or here.
 *
 * Every entry is served twice (API-5w): the list at `path`, and one row at `path/{id}`, read through the
 * same row rule as the list, so a row the list would not show is a 404 by id too.
 *
 * `changedAt` names the column a list is ordered, cursored and `updated_since`-filtered by. Absent means
 * `updated_at`. An append-only table has no `updated_at` — its rows are written once — so it names the
 * time it was written instead (`sent_at` on dispatches): the same sync loop then reads it unchanged.
 */
export type V1ChangeColumn = "updated_at" | "sent_at";

export interface V1Resource {
  /** Path under `/v1`, plural noun (`/drivers`). */
  path: `/${string}`;
  section: AppSection;
  module?: ModuleKey;
  /** OpenAPI tag and summary. */
  tag: string;
  summary: string;
  /** The row's name in the spec's `components/schemas`; its page is `<schemaName>List`. */
  schemaName: string;
  item: z.ZodObject;
  changedAt?: V1ChangeColumn;
}

/** The column a resource's list is ordered by (see `changedAt`). */
export const v1ChangeColumn = (r: V1Resource): V1ChangeColumn => r.changedAt ?? "updated_at";

export const V1_RESOURCES = [
  {
    path: "/drivers",
    section: "roster",
    tag: "Drivers",
    summary: "List the carrier's drivers",
    schemaName: "Driver",
    item: v1DriverSchema,
  },
  {
    path: "/trucks",
    section: "equipment",
    tag: "Trucks",
    summary: "List the carrier's trucks",
    schemaName: "Truck",
    item: v1TruckSchema,
  },
  {
    path: "/trailers",
    section: "equipment",
    tag: "Trailers",
    summary: "List the carrier's trailers",
    schemaName: "Trailer",
    item: v1TrailerSchema,
  },
  {
    path: "/loads",
    section: "dispatch",
    module: "dispatch",
    tag: "Loads",
    summary: "List the carrier's loads",
    schemaName: "Load",
    item: v1LoadSchema,
  },
  {
    path: "/load-stops",
    section: "dispatch",
    module: "dispatch",
    tag: "Load stops",
    summary: "List the stops of the carrier's loads",
    schemaName: "LoadStop",
    item: v1LoadStopSchema,
  },
  {
    path: "/load-dispatches",
    section: "dispatch",
    module: "dispatch",
    tag: "Load dispatches",
    summary: "List every time a load was sent to a driver",
    schemaName: "LoadDispatch",
    item: v1LoadDispatchSchema,
    changedAt: "sent_at",
  },
  {
    path: "/fuel-transactions",
    section: "fuel",
    tag: "Fuel transactions",
    summary: "List the carrier's fuel fills",
    schemaName: "FuelTransaction",
    item: v1FuelTransactionSchema,
  },
] as const satisfies readonly V1Resource[];

/**
 * The `/v1` writes (INTEGRATION-API-PLAN API-5w): actions on a resource, as sub-resources
 * (D-API13: `POST /v1/loads/{id}/dispatch`), each one a button an office page already offers.
 *
 * Same single-catalogue rule as `V1_RESOURCES`: the router mounts one route per entry and the OpenAPI
 * generator writes one operation per entry, so neither can describe a write the other lacks. `section`
 * is checked at `manage`, the level the page's own route checks, and `module` first where that page's
 * router has one. Every POST needs `Idempotency-Key` (API-4i), which the router applies to all of `/v1`.
 */
export interface V1Action {
  /** The resource it acts on (a `V1_RESOURCES` path), and the action's own segment after `/{id}`. */
  resource: (typeof V1_RESOURCES)[number]["path"];
  action: string;
  section: AppSection;
  module?: ModuleKey;
  operationId: string;
  summary: string;
  description: string;
  /** Status of a successful answer. */
  status: 200 | 201;
  request: z.ZodObject;
  response: z.ZodObject;
  /** `components/schemas` names for request and response. */
  requestName: string;
  responseName: string;
  /** Refusals specific to this action, by status, worded for a partner. */
  refusals: Readonly<Record<string, string>>;
}

export const V1_ACTIONS = [
  {
    resource: "/loads",
    action: "dispatch",
    section: "dispatch",
    module: "dispatch",
    operationId: "dispatchLoad",
    summary: "Send a load to a driver",
    description:
      "What Send does on the dispatch board: puts the load in the driver's app when they have an app login, otherwise records it on the text channel with the reason it was not texted. Only an open McLeod load can be sent. Each call records a new dispatch; send the same `Idempotency-Key` to retry safely.",
    status: 201,
    request: v1DispatchLoadRequestSchema,
    response: v1LoadDispatchSchema,
    requestName: "DispatchLoadRequest",
    responseName: "LoadDispatch",
    refusals: {
      "404": "No such load in this carrier (`not_found`).",
      "409":
        "The load or the driver cannot be used now: `load_closed` (delivered or canceled), `not_a_mcleod_load`, or `return_to_duty_required` (the driver may not be put on a load yet).",
      "422": "`unknown_driver`: not an active driver of this carrier.",
    },
  },
] as const satisfies readonly V1Action[];

/** The Express path of an action (`/loads/:id/dispatch`) and its OpenAPI path (`/loads/{id}/dispatch`). */
export const v1ActionRoute = (a: Pick<V1Action, "resource" | "action">): string => `${a.resource}/:id/${a.action}`;
export const v1ActionPath = (a: Pick<V1Action, "resource" | "action">): string => `${a.resource}/{id}/${a.action}`;
