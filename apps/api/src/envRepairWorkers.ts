import { z } from "zod";

/**
 * The repair workers' environment (`docs/plans/architecture/REPAIR-WORKER-PLAN.md`), split out of `env.ts` on the
 * `envUnitFiles.ts` precedent: one plan, one group of variables, and `env.ts` sits near its 500-line budget. Spread
 * into the one schema, so a deployment still gets one parse.
 */
export const repairWorkersEnvFields = {
  // Reading a shop's repair bill with the document reader (RW-B1, the `repair_bill` profile) — model spend, a switch
  // of its own, as every profile has. OFF by default, unlike the file papers' and the MVR's: the owner's ruling is
  // that the repair workers ship switched off (REPAIR-WORKER-PLAN D-RW18), and nothing queues a bill read until the
  // mail intake (RW-B3) and the worker (RW-B4) exist. The operator turns it on with the worker.
  REPAIR_BILL_READING: z.enum(["on", "off"]).default("off"),
};
