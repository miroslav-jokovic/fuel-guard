import { CARD_CAPABILITY_CONTRACTS } from "../efs/registry.js";
import { defineAction, type ActionApproval, type ActionContract, type ActionRisk } from "./action.js";

/**
 * EFS's card capabilities, MAPPED into the action registry — not rewritten (D-ORC13, D-AIN3 "EFS migrates
 * last, as a mapping, because it already works").
 *
 * Each card `CapabilityContract` keeps everything it has (route, write bucket, scope, vocabulary, drawer UI)
 * and stays the source of its key, intent, schema and audit action; this file adds only the two facts the
 * runner needs that EFS never had to state: how dangerous the write is, and who must approve it when a
 * playbook proposes it.
 *
 * ── Why every card write is `money` or `irreversible` ────────────────────────────────────────────
 * A card write decides whether a driver can buy fuel and how much — a hold strands a truck, an unlock or an
 * override releases spend. That is money in both directions, so none of them may ever run in `act`
 * (D-ORC13; the plan's §9 "no card hold … in act mode"). `card_deactivate` is `irreversible`: it is the one route to
 * `Inactive`, which `cardControlContract.ts` reserves for "a card being retired" while calling Hold the
 * reversible state. A retirement is the end of a card's working life, so the orchestrator treats it as one. Every one needs a second approver when a playbook proposes it, which
 * is where CARD-FRAUD-ALERTS left card holds (CCF6). A person on the card page still works as today —
 * this table governs only what the orchestrator may propose.
 *
 * ── Why a table and not a field on the EFS contract ──────────────────────────────────────────────
 * The EFS contracts are lane-owned elsewhere and frozen evidence of a proven capability set; adding a field
 * there would make every one of them change for a consumer they do not know about. The test asserts the
 * table and `CARD_CAPABILITY_CONTRACTS` have exactly the same keys, so a seventh card capability cannot
 * arrive without someone deciding its risk here.
 */
export const EFS_CARD_ACTION_RISK: Readonly<Record<string, { risk: ActionRisk; approval: ActionApproval }>> = {
  card_lock: { risk: "money", approval: "second_approver" },
  card_unlock: { risk: "money", approval: "second_approver" },
  card_deactivate: { risk: "irreversible", approval: "second_approver" },
  override_grant: { risk: "money", approval: "second_approver" },
  override_clear: { risk: "money", approval: "second_approver" },
  delete_override: { risk: "money", approval: "second_approver" },
  prompts_set: { risk: "money", approval: "second_approver" },
};

/** A card write blocks on SOAP and a verifying re-read (`EFS_CARD_VERIFY_RETRY_MS`); measured at ~5 s. */
const EFS_CARD_TIMEOUT_MS = 60_000;

/** One action per card contract, keyed `efs.<contract key>`. Throws if a contract has no risk row. */
export function efsCardActions(): ActionContract[] {
  return Object.values(CARD_CAPABILITY_CONTRACTS).map((c) => {
    const rule = EFS_CARD_ACTION_RISK[c.key];
    if (!rule) throw new Error(`EFS capability "${c.key}" has no row in EFS_CARD_ACTION_RISK — decide its risk before it can be registered.`);
    return defineAction({
      key: `efs.${c.key}`,
      module: "efs",
      target: "efs.card",
      intent: c.intent,
      input: c.schema,
      risk: rule.risk,
      approval: rule.approval,
      idempotency: "required",
      timeoutMs: EFS_CARD_TIMEOUT_MS,
      auditAction: c.auditAction,
      // The card routes mount behind `requireSection("fuel")` (`modules/efs/router.ts`).
      sectionRequired: "fuel",
    });
  });
}
