import { buildActionRegistry } from "./action.js";
import { efsCardActions } from "./efs.js";
import { samsaraActions } from "../samsaraMessagesContract.js";

export * from "./action.js";
export * from "./ledger.js";
export { EFS_CARD_ACTION_RISK, efsCardActions } from "./efs.js";

/**
 * Every action the orchestrator may name, by key (D-ORC13).
 *
 * A collector lane adds its actions with ONE additive line here (plan §8.1 "shared registries are one-line
 * additive edits") — e.g. `...samsaraActions(),` from `./samsara.js` declared beside its contracts.
 * `buildActionRegistry` refuses a duplicate key, so two lanes cannot silently shadow each other.
 */
export const ACTION_REGISTRY = buildActionRegistry([
  ...efsCardActions(),
  ...samsaraActions(),
]);
