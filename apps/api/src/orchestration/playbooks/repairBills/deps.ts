// The `repair_bills` runtime's reads and its one write, bound to the admin client (RW-B4). The composition root
// builds them once: `repairBillsRuntime(repairBillsDeps(admin))` — the line MAIN adds to `opsRegistry.ts`.
import type { SupabaseClient } from "@supabase/supabase-js";
import { readOfBytes } from "../../../modules/document-reading/index.js";
import {
  billMatchSources, billUnitSubject, fileAlreadySettled, matchBill, readBillMail, readBillMatchBase, readFleetpalPaperworkSyncedAt, settleBillMailHandedOff, stampBillMailRun,
} from "../../../modules/fleetpal/index.js";
import { readRunSucceededActions } from "../../../modules/ops/index.js";
import { REPAIR_BILLS_OPEN_CASE_ACTION } from "@silvicom/shared";
import type { RepairBillsDeps } from "./runtime.js";

export function repairBillsDeps(admin: SupabaseClient): RepairBillsDeps {
  return {
    readMail: (orgId, id) => readBillMail(admin, orgId, id),
    readBill: (orgId, sha256) => readOfBytes(admin, orgId, sha256, "repair_bill"),
    async matchBill(orgId, bill, mail) {
      // FleetPal as it stands now (no `asOf`): the replay's `asOf` is for scoring the past, the worker lives now.
      const base = await readBillMatchBase(admin, orgId);
      const alreadySettled = await fileAlreadySettled(admin, orgId, mail.fileSha256, mail.id);
      return matchBill(bill, billMatchSources(admin, orgId, base, { alreadySettled }));
    },
    unitSubject: (orgId, unitFleetpalId) => billUnitSubject(admin, orgId, unitFleetpalId),
    handOffs: (orgId, runId) => readRunSucceededActions(admin, orgId, runId, REPAIR_BILLS_OPEN_CASE_ACTION),
    settleHandedOff: (orgId, id, reason, followUpId, now) => settleBillMailHandedOff(admin, orgId, id, reason, followUpId, now),
    fleetpalSyncedAt: (orgId) => readFleetpalPaperworkSyncedAt(admin, orgId),
    stampRun: (orgId, id, runId) => stampBillMailRun(admin, orgId, id, runId),
  };
}
