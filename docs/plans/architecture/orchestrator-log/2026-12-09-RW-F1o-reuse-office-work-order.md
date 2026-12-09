# RW-F1o — reuse a FleetPal work order the office opened (lane F, 2026-12-09)

Ruling D-RW52: a bill exactly matched to a FleetPal work order the office opened drafts a 360 order that carries
that work order (0752). Lane F then reuses the work order and its existing jobs, matched by component, and never
creates either. `office_job_missing` stops the write with nothing sent.

Recorder-only: no FleetPal request was sent (RB1 + RB8 open, RW-F0 not run).

## Facts the code depends on, and where each was verified

| Fact | Source |
|---|---|
| The draft door stores `fleetpal_work_order_id` / `fleetpal_purchase_order_id` on the row at draft | `supabase/migrations/0752_…sql` (the insert column list, line 146; the `drafted` event payload, line 159) |
| So at approval `fleetpal.workOrderId` already holds the office's id, and `fleetpal_recorded` of the same id is allowed | 0752 lines 305–306: only a *different* id is refused |
| Only the draft says whose work order it was: our own run's recorded id lands in the same column | 0752 line 329, `coalesce(fleetpal_work_order_id, …)` |
| `Job.component` and `JobRequest.component` are both a `/v1/vmrs-components` id, so a read job compares with the 360 line's `componentFleetpalId` | `docs/FleetPal/Fleetpal API.json`, `Job.properties.component` |
| A work order's statuses are `PENDING, OPEN, COMPLETED, CLOSED, CANCELED` | same file, `WorkOrder.status` |
| Lane W's DTO carries the draft id as `fleetpal.workOrderFromDraft`, read from the append-only `drafted` event (D-RW64) | `maintenance/workOrders/fleetpalReads.ts`, commit 6c7213127 |
| MAIN's adapter copies `fleetpal` whole (`fleetpal: { ...o.fleetpal }`), so a field of the same name and place needs no adapter line | `orchestration/fleetpalWritePorts.ts` `repairOrderForFleetpalOf` on `origin/main` c2b240176 |

## What changed

- `RepairOrderForFleetpal.fleetpal.workOrderFromDraft` (`write/ports.ts`): the office's work order as the draft named
  it, or null when 360 opens one — lane W's name and place, so it arrives through MAIN's adapter unchanged.
- `write/steps.ts`:
  - `ensureWorkOrder`, on an order with a draft id: never looks up by marker and never creates. It reads the
    office's work order and refuses, before anything is sent:
    - `office_work_order_mismatch`: the order records a different id;
    - `office_work_order_other_unit`: the work order is on another FleetPal unit than the order's;
    - `office_work_order_canceled`.
  - `ensureJobs` and `ensureJob` call `claimOfficeJobs`. Each missing line gets the one job on the work order with
    its component that no other line holds. All lines are matched before any is recorded, and none is created:
    - none → `office_job_missing: line N … component X`;
    - two, or two lines on one job → `office_job_ambiguous`.
  - The purchase order, invoice, file and completion steps are unchanged. They find the office's WORK_ORDER purchase
    order by `work_order` + `type`, or take the id the draft stored.

## Waits on

Nothing since 2026-12-10. The plan was a top-level `draftFleetpalWorkOrderId` plus one adapter line from MAIN;
lane W's D-RW64 read landed inside `fleetpal` instead, and the port now takes the same field there, so the adapter's
spread carries it and the adapter line is not needed. `record()` keeps it when it rebuilds `fleetpal`.

## Tests (`write/actions.test.ts`, "⚠ a work order the office opened is reused, never re-created (D-RW52)")

- The whole paperwork goes onto the office's work order: jobs are claimed by component, then the invoice, file and
  completion. No work-order or job POST is sent.
- A lone `create_job` claims its line's job and writes nothing.
- ⚠ `office_job_missing`: nothing is sent and nothing is recorded.
- `office_job_ambiguous`: two jobs for one component, and two lines sharing the only job.
- Another unit, or `CANCELED`, is refused before anything is sent. So is a recorded id that differs from the
  draft's.
- An order with no draft id still opens its own work order and jobs.
