import { z } from "zod";
import { dispatchLoadRequestSchema, LOAD_DISPATCH_CHANNELS, LOAD_DISPATCH_OUTCOMES, type LoadDispatch } from "../loadDispatchContract.js";
import { recordId } from "../recordId.js";
import { v1InstantSchema } from "./envelope.js";

/**
 * `POST /v1/loads/{id}/dispatch` — send a McLeod load to a driver (INTEGRATION-API-PLAN API-5w, dispatch
 * wave; the act itself is LOADS-MIRROR-PLAN LR-D2, D-LMR5).
 *
 * The request is the board's own `dispatchLoadRequestSchema` with its one field renamed to the `/v1`
 * spelling (D-API13: snake_case on the wire), its rule taken from that schema rather than retyped. The
 * response is the record Send writes (`LoadDispatch`), minus two fields a partner has no use for:
 * `driverName` (the driver is `/v1/drivers/{driver_id}`) and `sentBy` (our principal's user id, which
 * for an API token is the system principal of D-API22 — the token's own audit trail says who sent it).
 */
export const v1DispatchLoadRequestSchema = z.object({
  driver_id: dispatchLoadRequestSchema.shape.driverId.meta({ description: "The `/v1/drivers` id of the driver to send the load to." }),
});
export type V1DispatchLoadRequest = z.infer<typeof v1DispatchLoadRequestSchema>;

export const v1LoadDispatchSchema = z
  .object({
    id: recordId(),
    load_id: recordId(),
    driver_id: recordId(),
    sent_at: v1InstantSchema,
    channel: z.enum(LOAD_DISPATCH_CHANNELS).meta({
      description: "`app`: the load is now in the driver's app. `sms`: the driver has no app login, so a text was the channel.",
    }),
    outcome: z.enum(LOAD_DISPATCH_OUTCOMES).meta({
      description: "`sent`, or `not_sent` / `failed` with the reason in `outcome_reason`. A load that was not sent is still recorded.",
    }),
    outcome_reason: z.string().nullable().meta({ description: "Null when sent; otherwise a stable code, e.g. `sms_not_configured`." }),
    body: z.string().meta({ description: "The exact text the driver was shown." }),
  })
  .meta({ description: "One dispatch: the load sent to one driver, as recorded." });
export type V1LoadDispatch = z.infer<typeof v1LoadDispatchSchema>;

/**
 * `GET /v1/load-dispatches` (API-5w): the same record, read back — every Send, from the board or from
 * `/v1`, in the order it happened. The field names ARE `load_dispatches`' column names, so the list
 * selects exactly the published fields and nothing else (`recipient`, the driver's phone, and
 * `provider_message_id` stay home). `load_dispatches` is append-only (0370's guard), so the list is
 * ordered by `sent_at` — the one time a row changes — under the shared paging rule (`changedAt`).
 */
export const V1_LOAD_DISPATCH_COLUMNS = Object.keys(v1LoadDispatchSchema.shape).join(", ");

/** The board's record in the `/v1` spelling — the only mapping between the two. */
export function toV1LoadDispatch(d: LoadDispatch): V1LoadDispatch {
  return {
    id: d.id,
    load_id: d.loadId,
    driver_id: d.driverId,
    sent_at: d.sentAt,
    channel: d.channel,
    outcome: d.outcome,
    outcome_reason: d.outcomeReason,
    body: d.body,
  };
}
