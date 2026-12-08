# RW-W1b — FleetPal's three required fields on the 360 work order (migration 0742) · 2026-12-08

Lane W (Chat 1 BLACK). Plan: `REPAIR-WORKER-PLAN.md` §4e D-RW33. Migration-only PR; MAIN merges it.

## What was built

- `supabase/migrations/0742_repair_work_order_fleetpal_fields.sql`:
  - Three nullable columns on `repair_work_orders`: `priority` (`HIGH | MEDIUM | LOW`), `repair_priority_class`
    (`SCHEDULED | NON_SCHEDULED | EMERGENCY`), `started` (timestamptz). Each enum is also a column CHECK.
  - `repair_wo_check_fleetpal_fields`, `repair_wo_started`, `repair_wo_assert_fleetpal_fields`: internal helpers,
    revoked from every client role.
  - `draft_repair_work_order` and `act_on_repair_work_order` replaced whole, with 0737's signatures. Only three things
    change:
    - a draft takes the three as proposals;
    - `edited` changes the ones present in its payload;
    - `approved` asserts all three and names the missing ones.

    The diff of both functions against 0737 is exactly those lines.
- `supabase/tests/repair-work-orders.test.mjs`: 73 → 102 assertions. Section 7 is new. The three existing approvals
  now carry the fields (`FP`), because without them they are refused. That refusal is the rule working.
- `docs/ARCHITECTURE.md`: one sentence on the `maintenance` row.
- `supabase/schema.generated.sql`: regenerated.

## Design choices a reader should know

- **Refused at approval, not at submit.** D-RW33 says "Approve is refused while any is empty". The approver is the
  person who answers them, and a drafter (a worker) often cannot. Submit still needs only 0737's whole order.
- **Values outside the enums are RW004 (422), not 23514.** The functions check first, so the API gets its usual
  refusal code. The column CHECKs back them up for any write that goes around the functions, and the matrix proves
  both.
- **`started` must carry its offset.** The spec's `format: date-time` is RFC 3339 §5.6, where the offset is
  mandatory. A bare `2026-12-08T14:30:00` would be read in the database's zone (UTC), five or six hours off for a
  Central-time shop. A bare date, an impossible date and free text are all refused.
- **No table CHECK ties `approved` to the three fields.** Adding one would fail on any approved staging row from
  before 0742. A `NOT VALID` one would refuse lane F's `fleetpal_recorded` on such a row, because Postgres checks it
  on every UPDATE. The function is the one writer, so the rule lives there.
- **An approved order's fields cannot change.** `edited` was already refused once an order is approved (0737). A
  bill above the approved amount sends the order back to `awaiting_approval`, and the fields it keeps are confirmed
  again with the new approval.

## Facts verified, with sources

| Fact | Source |
|---|---|
| `WorkOrderPriorityEnum` = `HIGH`, `MEDIUM`, `LOW` | https://openapi.fleetpal.io/v1/openapi.json, read 2026-12-08, `components.schemas` |
| `RepairPriorityClassEnum` = `SCHEDULED`, `NON_SCHEDULED`, `EMERGENCY` ("EMERGENCY roadside or breakdown") | same |
| `WorkOrderRequest.required` includes `priority`, `repair_priority_class` | same |
| `WorkOrderOpenRequest.started`: date-time, "When work began. Required from PENDING."; used by `POST /v1/work-orders/{id}/open` | same |
| Wire format is snake_case, so the column names match FleetPal's field names | same, `info.description` "Conventions" |
| Production holds 0 `repair_work_orders` rows, so no live order is affected | `supabase db query --linked`, read-only, 2026-12-08 |
| 0742 is above main's newest migration (0741) | `git ls-tree --name-only origin/main supabase/migrations/`, 2026-12-08 |

## Open for MAIN (not decided here)

- **Should `started` be refused when it lies in the future?** FleetPal's spec says only "When work began". I have not
  added the rule because the plan does not state it. Candidate answers: (a) no rule, which is what shipped; (b) refuse
  anything more than N minutes ahead of `now()`. My recommendation is (a) until a real future value shows up. The
  approver types it, and the drawer can warn without the database refusing.

## Next

After MAIN posts "0742 on staging": the drawer's three pickers, and `bill.sha256` / `bill.documentSourceId` on
`RepairWorkOrderDto`, in one code PR with the design check.
