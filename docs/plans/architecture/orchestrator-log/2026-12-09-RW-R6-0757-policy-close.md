# RW-R6 — migration 0757: the road worker may close a case it judged not a repair (audit R#2, second half) · 2026-12-09

Lane R (Chat 5, BLUE). MAIN's audit rulings: "`not_a_repair` closes through a policy door — migration **0757**
reserved." This PR is the migration only, and MAIN merges it. The caller (a repairs close action) waits for
"0757 on staging".

## Why

The worker's `not_a_repair` ended its run but wrote nothing to the case. The case stayed open, nothing moved its
`updated_at`, and no run ever looked at it again (audit finding #2(b)).

## What 0757 adds

One function, `close_breakdown_as_policy(org, policy, run, id, version, why)`. It is service_role only. It closes
the case `not_needed`, and only when every one of these holds:
- the run is this org's;
- the version is the one the run decided on (BD002);
- no detector signal reached the case after the run started (BD002);
- the case is open (BD003);
- a policy opened it (BD003);
- no person has acted on it (BD003);
- no FleetPal issue is waiting for approval (BD003).

`why` is optional and at most 400 characters. `closed_by` stays null; the `closed` event names the policy and the run.

## Measured while building

My first draft checked the version only. The matrix showed that a detector signal does not move `version`: 0740's
`breakdown_record_signal` moves only `updated_at`. A close could therefore land under an answer given before the
case's newest signal. The guard is the run's start: a signal newer than the run's `created_at` refuses the close.
A newer run, started from the case's new `updated_at`, decides again.

## Proven by

`supabase/tests/breakdown-close-as-policy.test.mjs` passes 24/24, including:
- "⚠ a case that took a new signal after the run started is refused, even at the same version (BD002)";
- "⚠ a case a person has acted on (a note) is refused (BD003)";
- the same lamp after the policy's close writes nothing (0746 holds).

Mutation checks:
- the signal guard disabled → 2 failures;
- the person guard disabled → 2 failures.

## Next

After "0757 on staging":
- a `roadrepair` close action plus its executor (the registry line goes to MAIN);
- the repairs plan for `not_a_repair`;
- `RepairsCaseFacts` keeps the case's version.
