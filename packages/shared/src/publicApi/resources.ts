import type { z } from "zod";
import type { AppSection } from "../auth.js";
import type { ModuleKey } from "../entitlements.js";
import { v1DriverSchema } from "./drivers.js";
import { v1TrailerSchema, v1TruckSchema } from "./equipment.js";
import { v1FuelTransactionSchema } from "./fuel.js";
import { v1LoadSchema, v1LoadStopSchema } from "./loads.js";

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
 */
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
}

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
    path: "/fuel-transactions",
    section: "fuel",
    tag: "Fuel transactions",
    summary: "List the carrier's fuel fills",
    schemaName: "FuelTransaction",
    item: v1FuelTransactionSchema,
  },
] as const satisfies readonly V1Resource[];
