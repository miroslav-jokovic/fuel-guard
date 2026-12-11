import { definePlaybook } from "../playbookContract.js";
import { REPAIRS_CASES_KEY } from "./repairsSignals.js";

/**
 * The detectors' own switch (REPAIR-WORKER-PLAN audit R#3, MAIN's ruling 2026-12-09): `repairs_cases` decides whether
 * the road worker's detectors (`orchestration/playbooks/repairs/detector.ts`, `tireDetector.ts`) OPEN breakdown cases
 * by themselves; `repairs` decides what the worker then does on a case (the driver text, the hand-off). Before R#3
 * one key governed both, so turning automatic cases on also turned on driver texts — the two could not be staged.
 * Now the owner can let the detectors open cases (an ACT: a case is a write people act on, D-ORC50) while the worker
 * stays in Shadow on the cases they open.
 *
 * ── WHY A DECLARATION WITH NO RUNS ────────────────────────────────────────────────────────────────────────────
 * A switch is saved through `PUT /api/ops/playbooks/:key/settings`, which answers only for a declared contract, and
 * the settings row's pilot/holdout lists, the org cap and the kill switch are the engine's (`effectiveMode`). So the
 * detectors' switch is a declaration the settings page lists — "Road repairs — automatic cases" — and nothing else:
 *   - no runs: nothing starts one, and no runtime is handed to the runner (MAIN's `opsRegistry.ts` hands this contract
 *     to the settings router only). The detectors read `readSwitches(orgId, "repairs_cases")` once per pass;
 *   - no actions: the case opens through roadrepair's own door (0740 + 0746, `open_breakdown_as_policy`), not an
 *     `ACTION_REGISTRY` capability, and it still opens as `policy:repairs` — the case is the road worker's;
 *   - the gate, ladder and limits below are what the engine requires of every declaration; with no runs none is
 *     ever asked. The case's ladder is the `repairs` playbook's, once a run hands the case to a person.
 * That an engine switch must be declared as a playbook to exist is the engine's shape (D-ORC3); the alternative, a
 * switch-only declaration kind, is lane R's question to MAIN (status file 2026-12-10).
 */
export const repairsCasesPlaybook = definePlaybook<Record<string, never>, never>({
  key: REPAIRS_CASES_KEY,
  label: "Road repairs — automatic cases",
  version: 1,
  // What the detectors read: red STOP lamps and open DVIR defects (`samsara_warnings`), and the tire workers'
  // hand-offs (`tire_signal_episodes`, the trailers' `trailer_air_days`).
  signals: ["samsara_warnings", "tire_signal_episodes", "trailer_air_days"],
  facts: [],
  holdReasons: [],
  gate: () => ({ act: true }),
  actions: [],
  recheckAfterMin: 5,
  maxAttempts: 1,
  escalation: [],
  caseCategory: "maintenance",
  severityOf: () => "high",
  weeklyReport: { metrics: ["cases_opened"] },
  // Never read (no runs). The figures repeat `repairs`' so the settings page never shows a looser number.
  limits: { perDriverPerDay: 2, perOrgPerDay: 60 },
});
