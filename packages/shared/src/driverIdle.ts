import { z } from "zod";

/**
 * The driver's own idle time for one week of their score (DRIVER-APP-ENTERPRISE-PLAN DF-13, S8f): their row of the
 * office Idling page's Drivers tab (`computeIdleDriverBoard`, read by idle's `readIdleDriverBoard`) — the same hours,
 * never recomputed for the app. Only the driver's own row leaves the API; the dollars stay office-side (the cost basis
 * is the carrier's). Null when the rollup attributes no day of that week to them.
 */
export const driverIdleQuerySchema = z
  .object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
  .refine((q) => q.from <= q.to && (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 31, "A range of at most 31 days");

export const driverIdleResponseSchema = z.object({
  from: z.string(),
  to: z.string(),
  idle: z
    .object({ engineOnH: z.number(), idleH: z.number(), avoidableH: z.number(), idlePct: z.number() })
    .nullable(),
});
export type DriverIdleResponse = z.infer<typeof driverIdleResponseSchema>;
