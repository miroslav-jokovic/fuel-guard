# FleetPal — the maintenance collector, and the first per-unit repair cost the stack has ever held · 2026-09-10

**Status:** ACTIVE. **F0–F3 shipped 2026-09-10; resume at F4.** **Owner:** Miki.
**Section:** `maintenance`. **Module:** `apps/api/src/modules/fleetpal/` — a collector under
D-ARC1/D-ARC3, arriving through the D-SEP8 gate.

**Session handoff:** [HANDOFF-2026-09-10-FLEETPAL](./HANDOFF-2026-09-10-FLEETPAL.md) — where the
build stopped, what is proven against fixtures versus what has never spoken to the vendor, F4 in the
order to do it, and the eight traps that already cost time. **Read it first.**

**Supersedes** `INVENTORY-PLAN.md` §I14 as the queue for FleetPal work. I14 stays in the tree as the
record of the 2026-09-09 readiness audit that found nothing in I0–I3 blocking this, and its Q9
ruling is carried forward verbatim as **D-FP12** below.

**Then:** `INVENTORY-PLAN.md` §2.7 and §8 (the 2026-09-09 FleetPal audit),
`FINANCE-FLEET-REPORT-PLAN.md` §0 (the rulings that took FleetPal out of Finance),
`docs/ARCHITECTURE.md` §2 (the `fleetpal` row) and `docs/MIGRATION-DISCIPLINE.md`.

---

## 0. Ground truth — the four rulings this plan starts from

The owner ruled all four on **2026-09-10**, before a line was written. Each closes a question that
would otherwise have been discovered halfway through a build.

- **The API key arrives in a couple of days, and the build does not wait for it.** Everything below
  except one named step is buildable, testable and mergeable with no credential at all — the
  contracts, the schema, the client, the matcher, the ingest, the read models and the screens all
  take fixtures. The key buys exactly one thing: the live smoke (**F4**) that turns the fixtures
  into recorded truth. Sequencing the build behind the key would waste the two days.
- **Per-truck maintenance expense is built, and it is an operational number** — Maintenance section
  only, never `financial_entries`, never the fleet report, and **always beside its coverage ratio**
  (D-FP4). The 2026-09-03 fleet ruling is untouched.
- **VMRS codes are stored; VMRS descriptions are never persisted** (D-FP8). No licence to buy, no
  contract to sign, and the reports still read in words.
- **FleetPal supplies the parts CATALOGUE; the shelf's opening balance comes from a physical count**
  (D-FP11). FleetPal has no quantity in its model at all, so there is nothing else it could supply.

---

## 1. Measured reality — 2026-09-10, `origin/main` at `3e39e9a`, migrations through 0333

### 1.1 What exists and is reused

| Thing | Where | How this plan uses it |
|---|---|---|
| `maintenance` section, live | `APP_SECTIONS` (`packages/shared/src/auth.ts:76`); manage = admin · fleet_manager · technician, view adds accountant · auditor (`auth.test.ts:226,234`) | every route below gates on it; nothing new in the matrix |
| Shop nav group, **fixed at six rows** by I4's ruling | `surfaces.ts:241–256` | this plan adds **no nav row** — it adds detail pages, cards and non-nav children |
| `recordMovement`, exported | `modules/maintenance/inventory/index.ts:11` | the ingest writes stock movements **through the owner's interface**, not `.from("part_movements")` |
| `PartMovementInput` carries a client-minted `id` (D-INV27) | `packages/shared/src/inventoryContract.ts` | a movement id derived from FleetPal's receipt-item / job-item id makes replay free |
| `createPart` / `updatePart`, exported | `inventory/index.ts:12` | the catalogue sync writes `parts` through the same door |
| Six closed movement reasons | `PART_MOVEMENT_REASONS` — received · issued · adjusted · transferred · counted · returned | the ingest uses **only** `received` and `issued`; it invents no seventh |
| `part_movements.work_order_ref`, `vehicle_id`, `trailer_id`, `unit_cost`, `supplier` | 0331 | the entire tie between our shelf and FleetPal's job (D-INV10). No schema change needed |
| Count sessions (I5, 0332) | `openCountSession` / `closeCountSession` | the opening-balance walk D-FP11 rules on. Already shipped |
| `secretBox` envelopes | `apps/api/src/lib/secretBox.ts` | `fleetpal_credentials`, on the 0091/0116/0012 precedent |
| Queue + `JobKind` + `KIND_CAPS` | `modules/org/jobs.ts:9`, `queue/handlers/index.ts`, `worker.ts:46` | the sync job kinds register here |
| `startAllSchedulers` | `apps/api/src/schedulers.ts:33` | one new poller, registered once. `docs/WORKER-DEPLOYMENT.md` first |
| `mcleod_ap_vouchers` (`invoice_number`, `vendor_id`, `amount`) | mcleod raw | the far side of the coverage bridge (§2.4) |
| `samsara_ifta_jurisdiction_miles`, `samsara_odometer_readings` | samsara raw | the denominator for cost-per-mile-per-truck, and the source of the meter push |

### 1.2 What does not exist

- **No `fleetpal` module, no table, no credential, no key.** Verified 2026-09-10: the only
  occurrence of the string in `apps/` is the header comment at
  `modules/maintenance/routes/index.ts:36` explaining why the old dedup contract was deleted.
- **No `fleetpal_id` on `parts`**, and no external id of any kind on it. `parts` is
  `part_number` · `description` · `manufacturer` · `category` · `unit_of_measure` · `upc` ·
  `image_path` · `last_cost` · `active` · `notes`. A renumbered FleetPal part would arrive as a
  duplicate today.
- **No external unit id on `vehicles` or `trailers`.** They carry `samsara_vehicle_id` /
  `samsara_asset_id` / `mcleod_trailer_id`, and nothing for FleetPal. **This plan does not add
  one** — see D-FP7.
- **No downtime anywhere in the stack.** Nothing records when a truck went out of service and came
  back. FleetPal's `started`/`completed` is the first source of it.
- **`vehicles.next_pm_due_odometer` and `next_pm_due_at` have had no writer since migration 0099
  created them.** Two dead columns, waiting for exactly this collector.

### 1.3 The gates — what each requires of this plan

| Gate | What it demands here |
|---|---|
| `lint:rls` | every new table `enable row level security`, no client policy → deny-all, API-only |
| `lint:table-writers` · `lint:table-modules` | a `fleetpal` entry per table in `scripts/table-modules.json` (`layer=raw`, except credentials/sync-state which are `infra`); **and the regenerated `supabase/schema.generated.sql` committed in the same PR** |
| `lint:table-access` | raw-layer `.from()` only inside `modules/fleetpal/`. The web never reads a `fleetpal_*` table; it reads an endpoint |
| `lint:boundaries` | `modules/fleetpal/` may not reach into another module's internals — the stock writes go through `modules/maintenance/inventory`'s exports, which is the permitted door |
| `lint:migrations` · `lint:migration-ordering` | next-numbered at execution, never pinned. **Every table here is new, so the two-merge rule does not apply** and each step's reader may ship with its own migration |
| `lint:upserts` | the ingest never `.upsert()`s a partial payload. Set-based UPDATE RPCs on the 0174/0175 pattern |
| `lint:filesize` · `lint:funcsize` | 500-line file / 200-line function budgets. The ingest is one file per resource family, not one `fleetpalIngest.ts` |
| `lint:comment-claims` | a comment claiming coverage quotes a real test title |
| `lint:matrix-exit` | every new table gets a PGlite matrix printing a `RESULT` line |
| `lint:surfaces` | new screens are `NAV_SURFACES` entries with `parent:`, not routes invented in `apps/web/src` |

### 1.4 Production measurements — 2026-09-10, `supabase db query --linked`

| Measurement | Value | Why it matters |
|---|---:|---|
| Active tractors | **207** | the match population |
| …carrying a VIN | **200** (96.6%) | VIN is a viable primary match key |
| Active trailers | **234** | trailers are the majority (D-INV12) |
| …carrying a VIN | **228** (97.4%) | ditto |
| Active units with **no** VIN | **13** | the `unit_number` fallback population, and it is small enough to reconcile by hand |
| Maintenance-and-tires GL family, Jan–Jul 2026 | **$1,383,683.90** over 15 accounts | the denominator of the coverage ratio (D-FP4) |
| `mcleod_gl_totals` grain | org × company × period × `post_module` × `glid` | **no equipment dimension**, which is why per-unit cost cannot come from the ledger |
| `mcleod_ap_vouchers` unit identification | free text in `description` ("754 Repair") | D-FS5 forbids guessing at it; it is not a per-truck source either |

### 1.5 The vendor spec, measured — `docs/FleetPal/Fleetpal API.json`, 830 KB, 71 endpoints

Read 2026-09-10. **The spec is gitignored** (beside the PSP guide), so nothing in CI can read it;
§F1 vendors a derived field manifest so the contracts can still be gated.

Conventions the client must honour: bearer `fp_…` (or `X-Api-Key`); `snake_case` both ways; **money
is a decimal number in currency units, not cents** and must be parsed into a decimal type, not a
binary float; **distances are canonical METRES** (÷ 1609.344); timestamps ISO 8601 UTC; `limit`
default 50 / max 200, walk by following `next`; `updated_after` is **exclusive**, so a stored
watermark does not re-deliver its own row; `DELETE` does not exist in v1 — objects archive or close;
unknown response fields must be ignored, not rejected.

**The complete filter matrix, which is what decides the sync design:**

```
units                      is_archived, model_year, number, ownership, vin, updated_after
work-orders                completed_after, number, priority, shop, status, unit, updated_after
jobs                       billable, source, unit, work_order, updated_after
job-items                  job, part, type, unit, work_order, updated_after
service-history            unit, period_start, period_end, component, shop, vendor,
                           customer, billable, work_order, updated_after
meters                     unit, type, source, timestamp_after, timestamp_before, updated_after
pm-schedules               unit, name, updated_after
parts                      number, universal_product_code, updated_after
vendors                    code, type, updated_after
shops                      code                                        ← no updated_after
issues                     unit, priority, status, updated_after
defects                    unit, severity, is_resolved, detected_after  ← NO updated_after
expirations                unit, is_completed, expires_before           ← NO updated_after
purchase-orders            work_order, vendor_location, number, status, type, updated_after
purchase-order-invoices    purchase_order, payable_to, number, dated_after/before, updated_after
purchase-order-receipts    purchase_order, invoice, number, created_after
purchase-order-receipt-items  purchase_order, purchase_order_item, receipt, type, created_after
vmrs-*                     code, level, parent, search                  ← NO updated_after
```

---

## 2. The findings that decide the shape

### 2.1 `GET /v1/service-history/` is the endpoint this whole plan exists for

It is a job on a **closed** work order, pre-joined by the vendor with exactly the context a
per-unit maintenance report needs, so a consumer never makes a second call per work order:

`unit` · `unit_owner_name` · `work_order_reference` · `shop` · `vendor` · `customer` ·
`started` · `completed` · `name` · `description` · `source` · `component` · `reason_for_repair` ·
`complaint` · `pm_schedule` / `defect` / `issue` · `billable` · `items_count` ·
**`total` · `total_parts` · `total_labor` · `total_fees` · `total_tax` · `total_services`** ·
**`total_labor_hours`** · **`odometer` · `engine_hours` · `hubometer` · `apu_hours`** (canonical
units, the reading nearest that work order).

Cost split five ways per job, labour hours, the meter at the time, the VMRS coding of what and why,
and whether it was planned. Cost per mile per truck, cost per VMRS system, PM-versus-breakdown
ratio and days-out-of-service all fall out of that one collection.

**It only covers closed work orders.** In-flight work — which is what "is truck 654 in the shop
right now" asks — comes from `/v1/work-orders` + `/v1/jobs` + `/v1/job-items`. Both are ingested;
neither substitutes for the other.

### 2.2 Per-unit maintenance cost exists nowhere else in the stack

`mcleod_gl_totals` has no equipment dimension (§1.4). `mcleod_ap_vouchers` identifies the truck in
free text D-FS5 forbids parsing. `truck_cost_schedules` was deleted by the fleet ruling. There is no
`pft_cost` configuration in McLeod (measured, `mcleod-data-model-traps`). FleetPal is the only
source of the fact, and that is why this collector is worth building even though Finance does not
want a dollar of it.

### 2.3 Operational truth and financial truth will disagree, and the gap is not an error

FleetPal knows what the shop spent **through FleetPal**. The GL knows what the company spent on
maintenance, every vendor, every channel — a roadside call invoiced straight to AP never touches
FleetPal. Summing FleetPal's per-unit totals and placing them next to the fleet report would put a
number covering an unknown fraction of $1.38M in front of somebody who reads it as all of it.

That is exactly the plausible-but-wrong figure D-FIN10 exists to refuse, and it is why D-FP4 makes
the coverage ratio part of the feature rather than a footnote.

> **⚠ CORRECTED 2026-09-21 — the direction of the disagreement was backwards, and it is bigger than
> this paragraph assumed.** Everything above predicted FleetPal would be a SUBSET of the ledger: "an
> unknown fraction of $1.38M". Measured for July 2026 against the live account and production:
>
> | | July 2026 |
> |---|---:|
> | McLeod GL maintenance family (15 signed accounts) | **$219,301.48** |
> | FleetPal service history — per-unit repairs, 208 units, 1,047 jobs | **$314,030.49** |
>
> FleetPal is a **superset**, by 43%. The five-way split says why: parts $153,246.53, **labour
> $100,883.60 over 982.6 hours**, services $55,456.55, fees and tax $4,443.81. The gap is $94,729
> and the labour line is $100,884. Strip labour and FleetPal reads **$213,147**, which lands within
> **2.8%** of the GL family and within **1.2%** of FleetPal's own purchase-order invoices
> ($215,782.05) — two independent corroborations of one seam.
>
> The reading: labour costed into a repair by the shop is **payroll in McLeod**, filed under wages
> and never under the maintenance family. Not proved which of those 982.6 hours are in-house versus
> billed on a vendor work order, so the mechanism is strongly indicated rather than established —
> but the arithmetic consequence is certain and is now **D-FP18**: a reconciliation that compares
> FleetPal's per-unit total to the GL family will be wrong every month by roughly the shop's
> payroll.

### 2.3a Neither source can answer "trucks or trailers" alone — and only one of them is close

Measured July 2026. McLeod's maintenance family names the equipment type on **four** of its fifteen
accounts and nowhere else:

| Attribution | Accounts | July |
|---|---|---:|
| Trailer, explicitly | Trailer Repair · OTR Trailer Tires | **$36,781.52** |
| Truck, explicitly | OTR Truck Tires · Truck Wash | **$3,808.35** |
| **Equipment-blind** | Tires ($71,290.62) · OTR Repairs over $1000 ($39,002.82) · Shop Parts ($37,401.48) · OTR Repairs under $1000 · Oil Change · Towing · Shop Supplies · Small Tools · Jump Start · Repairs and Maintenance | **$178,711.61** |

**81.5% of the ledger's maintenance spend cannot be attributed to an equipment type at all** — the
largest account in the family, Tires at $71,290.62, covers both. FleetPal attributes **100%** of it,
because every repair names a unit: all 1,047 July jobs resolved to a tractor or a trailer with none
left over.

| FleetPal, July 2026 | total | labour | ex-labour | jobs | units |
|---|---:|---:|---:|---:|---:|
| Tractors | $204,856.88 | $61,019.26 | $143,837.62 | 615 | 116 |
| Trailers | $109,173.61 | $39,864.34 | $69,309.28 | 432 | 92 |

Two things fall out. **Trailers are a third of the repair bill** and the ledger can see a fifth of
that. And **trailers are more labour-heavy** — 36.5% of their cost against 29.8% for tractors — so
the D-FP18 seam is not a constant and cannot be corrected with one fleet-wide percentage. This is
**D-FP19**, and it is the clearest statement of why this collector exists: the split the shop
manages by is one FleetPal knows exactly and the ledger mostly cannot.

### 2.4 The invoice bridge — how coverage is measured without touching Finance

FleetPal chains work to money:

```
work_order ──> GET /v1/purchase-orders?work_order=<id>   (type = WORK_ORDER)
           ──> GET /v1/purchase-order-invoices?purchase_order=<id>
                 → number      (the VENDOR's own invoice number, as entered)
                 → payable_to  (a /v1/vendors id)
```

`mcleod_ap_vouchers` carries `invoice_number` and `vendor_id`. Joining those two measures, per
month, what fraction of the GL maintenance family FleetPal actually saw. **No dollar crosses into
`financial_entries`, no dedup key is needed, and D-FLEET2 is not reopened** — the join produces a
*ratio*, which is a statement about coverage, not a second source of money.

The spec warns that a vendor invoice `number` is not unique across vendors, so the match key is
`(payable_to → vendor, number)`, never `number` alone.

> **⚠ Measured 2026-09-21 (F4): `payable_to` is null on 3,269 of 4,010 invoices — 81.5%.** The spec
> declares it `nullable` and says it names the payee *when that differs from the location that
> supplied the goods*, so a carrier that pays its suppliers directly leaves it null forever. F1 had
> typed it as required, which is the second half of the finding: the contract would have rejected
> the first real page it ever fetched.
>
> The bridge is not dead, but **its vendor key is `vendor_location`, with `payable_to` read as the
> override it is** — `coalesce(payable_to, vendor_location)` is the vendor of record, and it is
> populated on every row.
>
> **The McLeod side is worse, and it is the part that needs a ruling.** `Vendor.code` — offered by
> the vendor's own documentation as "the match key when syncing from an accounting system", i.e. the
> field that would join straight to `mcleod_ap_vouchers.vendor_id` — is populated on **1 of 761
> vendors**. So the join has to fall back to the invoice number plus a name comparison against
> McLeod's vendor master, which is a fuzzy match this repo does not do (D-FS5 forbids parsing
> McLeod's free text for exactly this reason). **Q9 below** records the choice; A3's fallback
> ("report coverage as a bound, and say so on the page") is the recommendation, and F9 does not
> start until it is ruled.

### 2.5 FleetPal has no on-hand quantity — anywhere

`Part` is `number` · `description` · `type` · `universal_product_code` · `component` ·
`manufacturer` · `manufacturer_part_number` · `unit_of_measure` · `position_applicable` ·
`serialized_part`. There is no quantity, no location, no reorder point, and no stock endpoint. This
is not an omission we can work around; it is the vendor's own model, and it is what D-INV10 was
asserted against and is now **confirmed by**: FleetPal models the part DEFINITION and the repair
JOB. The shelf is ours because the shelf is not theirs.

So "upload the inventory we have in FleetPal" can bring the catalogue and the movement *events*
(receipts in, job consumption out) — and cannot bring an opening balance. D-FP11 rules that the
opening balance comes from the count session I5 already shipped.

### 2.6 Identity: VIN first, unit number second, unmatched stays visible

`Unit` carries `number` (the fleet number, "how most integrations match their own records") and
`vin` (check-digit validated, stored uppercase). We hold both on `vehicles` and `trailers`, at
96.6% and 97.4% VIN coverage on the active fleet (§1.4).

Match on VIN, fall back to `unit_number`, and **leave the rest unmatched and shown as unmatched** —
the posture `/shop/repair-spend` already takes with McLeod's free-text units. Thirteen active units
is a reconciliation somebody can finish in an afternoon; a fuzzy matcher is a source of wrong
answers forever.

**Truck or trailer?** `Unit.vmrs_equipment_category` is the vendor's own answer. The matcher reads
it as a *hint* and the VIN/number match as the *decision*, because a unit that matches trailer 4102
is a trailer whatever its category says.

### 2.7 Three sync tiers, forced by the filter matrix

| Tier | Resources | Strategy |
|---|---|---|
| **Watermarked delta** | units, work-orders, jobs, job-items, service-history, meters, pm-schedules, parts, vendors, issues, purchase-orders, purchase-order-invoices | store the highest `updated` seen per resource in `fleetpal_sync_state`; pass it back as `updated_after`. Exclusive, so no row repeats itself |
| **Bounded re-read** | defects, expirations, shops, purchase-order-receipts(-items) | no `updated` column, so no watermark is possible. Defects: `is_resolved=false` in full **plus** `detected_after=<last run>` to catch newly-resolved ones. Expirations: `is_completed=false` in full — it is small. Receipts: `created_after` |
| **Catalogue, rarely** | the five `vmrs-*` collections | code + description, no watermark, small. Fetched on demand and never persisted (D-FP8) |

**Do not page by `offset` for a full sync.** The spec is explicit: results are newest-first and rows
added mid-walk shift between pages. Follow `next` for a single walk; page by `updated_after` for
stability across runs.

### 2.8 Webhooks are wake-up signals, never sources of truth

`work_order.completed` is the one event key the spec names; the catalogue is dynamic and
`GET /v1/webhook-events` against the live account is the only way to enumerate it (**F4**).

**Enumerated 2026-09-21 (F4) — thirty-eight keys, not one:**

```
defect.resolved                 issue.closed              purchase_order.opened      unit.archived
expiration.completed            issue.in_progress         purchase_order.vendor_completed
fault_code.ignored              issue.opened              sales_order.canceled       unit.status_changed
fault_code.resolved             issue.scheduled           sales_order.closed         unit.unarchived
fault_rule.applied              member.archived           sales_order.opened         vehicle.matched
invitation.accepted             member.unarchived         so_invoice.canceled        vendor.archived
invitation.sent                 pm_schedule.due_soon      so_invoice.closed          vendor.unarchived
purchase_order.canceled         purchase_order.closed     so_invoice.opened          vendor_location.archived
purchase_order.drafted          work_order.canceled       work_order.closed          vendor_location.unarchived
work_order.completed            work_order.opened         work_order.pended
```

Three of these change what F15 is worth. **`pm_schedule.due_soon`** is the PM worklist (F11) arriving
as a push rather than as a nightly recompute. **`work_order.opened` / `.pended` / `.closed`** make the
in-flight repair visible without polling work-orders + jobs + job-items on a cadence, which §2.1 had
assumed was the only way. **`unit.status_changed`** is the only signal we will ever get about the
opaque unit-status ids of §2.10.5 — the event fires, the status itself stays unresolvable.

⚠ **`fault_code.*` and `fault_rule.applied` fire for data no endpoint serves** (§2.10.7 — there is no
`/v1/fault-codes`). A subscriber would receive an event whose referenced resource cannot be fetched
back, which breaks the repo's standing webhook rule at the vendor rather than in our code. Do not
subscribe to them. The same is true of `invitation.*` and `member.*`: no `/v1/members` exists.

The delivery rules matter and are easy to get wrong:
- Verify `X-Fleetpal-Signature` = `sha256=` + HMAC-SHA256 over **`"{timestamp}.{rawBody}"`**, keyed
  with the subscription secret, `timestamp` being `X-Fleetpal-Timestamp` verbatim and `rawBody`
  being the bytes **before JSON parsing**. Constant-time compare (`safeEqual`). Reject a stale
  timestamp.
- Idempotency key is `X-Fleetpal-Delivery` — stable across retries.
- **Order by `X-Fleetpal-Event-Timestamp`, never `X-Fleetpal-Timestamp`.** The latter is *this
  attempt's* signing time, so a retried old event arrives looking newer than an event that
  succeeded first time. This is the trap the spec spells out and it would corrupt work-order state.
- The secret is returned **once**, at subscription creation. It goes into the secretBox envelope in
  the same transaction or it is lost.
- Respond 2xx fast, queue the work, and **fetch the referenced resource back through the
  authenticated API** — the repo's standing webhook rule.

### 2.9 VMRS is licensed IP, and the design avoids the licence rather than buying it

`component`, `complaint`, `reason_for_repair` and `manufacturer` come back as `code` + a
`description` in words. VMRS is licensed by TMC: internal use runs $1,000–2,500/yr and *shipping*
the descriptions inside a product is the ~$6,000/yr Distribution tier. Silvicom 360 is SaaS sold to
carriers, which is the distribution case.

**D-FP8: we persist the code and never the description.** A VMRS code recorded against a repair we
performed is a fact about our own maintenance; the code set's English is TMC's. Descriptions are
fetched from `/v1/vmrs-*` on demand into a short-lived in-process cache, rendered, and dropped. The
reports read in words, no contract is signed, and a later decision to license changes one resolver.

### 2.10 What FleetPal cannot give us — measured against the spec, not assumed

1. **DVIRs are dangling.** `Defect.dvirs` is an array of ids and **there is no `/v1/dvirs`
   endpoint**. We get defects, never the inspection report they came from. Anything the product
   wants to say about DVIRs must come from our own driver app.
2. **No technician — *corrected 2026-09-21 (F4)*: an unresolvable one.** `JobItem` carries a
   `technician` field the spec does not declare at all, populated on the labour lines (9 of 50 rows
   in the first sample). It is an opaque member id, and **there is no `/v1/members` endpoint** among
   the 71 — so we can tell that two repairs were done by the same person and never which person.
   That is the `Defect.dvirs` shape again (§2.10.1): an id with nothing to resolve it against. It is
   enough for "one technician's jobs come back more often than another's" and not enough to name
   them, so any surface built on it is anonymous by construction, not by policy.
3. **No wheel or axle position on a line.** `Part.position_applicable` is a boolean on the
   *catalogue*; `JobItem` carries no position value. Per-position tyre tracking is impossible.
4. **No warranty flag.** No warranty-recovery reporting is derivable.
5. **No unit status endpoint.** `Expiration.target_status` refers to "a unit status id" three times
   and nothing exposes those ids. `Unit` itself has only `archived`.
6. **No current meter on `Unit`.** Reconstruct from `/v1/meters`, or take it from a service-history
   row.
7. **No fault codes, no telematics — and FleetPal has them.** *Refined 2026-09-21 (F4):* the event
   catalogue carries `fault_code.ignored`, `fault_code.resolved` and `fault_rule.applied`, so the
   vendor plainly holds fault data; the REST API exposes no endpoint that serves it. The conclusion
   is unchanged and the reason is not: fault codes stay Samsara's because FleetPal will not hand
   them over, not because FleetPal does not have them. If a `/v1/fault-codes` ever appears, this is
   the paragraph to revisit.

Each of these is a gap in the *vendor*, not in this plan. None is worked around; where the product
needs the fact, the fact comes from our own source or the product does not claim it.

### 2.11 The meter push — the highest value per line in the integration

`POST /v1/meters` accepts a reading pushed **in**: `unit`, `type`
(`ODOMETER`/`ENGINE_HOURS`/`HUBOMETER`/`APU_HOURS`), `value`, `timestamp`. We already hold Samsara
odometer per vehicle per day. Pushing it makes FleetPal's PM schedules fire on real mileage instead
of on whatever the shop last typed into it.

Three vendor rules the pusher must respect, each an outright rejection if broken: the value is in
**canonical units** (metres, or hours); the meter type must **already be tracked on the unit** or
the request fails with `non_field_errors`; and a reading is rejected if it would sit **out of order
against the readings either side of its timestamp** — so the pusher sends monotone series and
treats an out-of-order rejection as expected, not as an error to retry.

This is also what finally feeds `vehicles.next_pm_due_odometer` / `next_pm_due_at`, dead since 0099.

---

## 3. Decisions

| # | Decision | Source |
|---|---|---|
| **D-FP1** | **FleetPal is a collector under D-ARC1/D-ARC3.** It owns its credentials, its `fleetpal_*` staging tables, its poller, its vendor error vocabulary and the mapping into core rows. Nothing outside `modules/fleetpal/` parses a FleetPal payload. | ARCHITECTURE §2 |
| **D-FP2** | **The collector writes no table it does not own.** Not `vehicles`, not `trailers`, not `financial_entries`, not `parts` / `part_stock` / `part_movements`. Where it must affect a core row it calls the owning module's **exported function** — `createPart`, `updatePart`, `recordMovement` — which is the door D-ARC3 provides and `lint:table-access` permits. | §1.3 |
| **D-FP3** | **Per-unit maintenance cost is an operational number in the Maintenance section.** It never reaches `financial_entries` and never appears in the fleet report. D-FLEET1, D-FLEET2 and D-FLEET8 stand untouched. | Owner 2026-09-10 |
| **D-FP4** | **Cost is never shown without its coverage ratio.** Every surface printing FleetPal money also prints, for the same months, FleetPal's invoiced total as a percentage of the GL maintenance family — computed from the §2.4 invoice bridge. A page that cannot compute the ratio does not print the cost. **Narrowed 2026-11-03 (D-SPU10, SHOP-PARTS-USAGE-PLAN.md): a part's UNIT price may show on Shop parts; this rule still governs every total.** | §2.3; owner 2026-09-10 |
| **D-FP5** | **`service-history` is the historical record; `work-orders` + `jobs` + `job-items` are the in-flight one.** Both are staged. Neither is derived from the other. | §2.1 |
| **D-FP6** | **Collectors stage the finest grain the source asserts (D-FLEET9).** `fleetpal_job_items` is line-grained. No pre-aggregation in the collector; the read model aggregates. | D-FLEET9 |
| **D-FP7** | **Identity resolution lives in `fleetpal_units`, not on the roster.** The collector adds no column to `vehicles` or `trailers`; its own table carries `fleetpal_id` alongside nullable `vehicle_id` / `trailer_id`. This keeps roster ownership intact and makes an unmatched unit a visible row rather than a missing join. | §2.6 |
| **D-FP8** | **VMRS codes are stored; VMRS descriptions are never persisted.** Resolved on demand from `/v1/vmrs-*` into a short-lived in-process cache and dropped after render. | §2.9; owner 2026-09-10 |
| **D-FP9** | **Money is parsed as a decimal, never a float**, and lands in `numeric` columns. Distances arrive in metres and are converted once, at the edge, by a named helper — never inline. | §1.5 |
| **D-FP10** | **A webhook is a wake-up signal.** Verify, dedupe on `X-Fleetpal-Delivery`, order on `X-Fleetpal-Event-Timestamp`, enqueue, and re-fetch the resource through the authenticated API. An unverifiable delivery is rejected, never accepted quietly. | §2.8 |
| **D-FP11** | **FleetPal supplies the parts catalogue; the opening balance comes from a count.** FleetPal has no quantity in its model. The I5 count session sets on-hand. The locked-header CSV stays the escape hatch for stock bought outside FleetPal. | §2.5; owner 2026-09-10 |
| **D-FP12** | **Stock arriving is received in FleetPal and ingested** (carried forward from INVENTORY-PLAN Q9, ruled (a) 2026-09-09). Our `receive` verb stays manual-only for stock bought outside a purchase order, and the drawer already says so. The ingest writes `received` movements with an id derived from FleetPal's receipt-item id. | INVENTORY-PLAN Q9 |
| **D-FP13** | **A `PART` job item is an `issued` movement**, carrying `work_order_ref`, `unit_cost` and the resolved `vehicle_id`/`trailer_id`. Its movement id is derived from the FleetPal job-item id, so a replay is a no-op. **It is not a spend event** — D-INV11 stands, GL `30230000` already holds the money. | §2.5, D-INV11 |
| **D-FP14** | **The unmatched unit is a first-class state, not an error.** Every read model reports its unmatched count, and no surface silently drops rows it could not resolve. | §2.6 |
| **D-FP15** | **The coverage ratio is a stated LOWER bound, and everything excluded could only raise it.** Q9(a) joins FleetPal's invoice number to `mcleod_ap_vouchers.invoice_number` with no vendor key, so the join has error in both directions: a number FleetPal formats differently is a missed match, and a number that collides across vendors is a false one. The headline therefore counts **only a FleetPal invoice number that matches exactly ONE maintenance-family voucher in the month** — unmatched numbers and multi-voucher collisions are excluded from it and reported beside it. Since the numerator is a subset sum of the denominator's own family, the ratio cannot exceed 100% and cannot overstate; "at least X%" is then true by construction rather than by hope. The page says "at least", in those words. | Owner Q9(a), 2026-09-21 |
| **D-FP18** | **Per-unit cost has TWO values and every surface names which one it is showing.** (a) **Operational cost** — the vendor's `total`, labour included. What a truck cost to keep running, and the headline on any maintenance surface, because it is the question a fleet manager is asking. (b) **External spend** — `total` less `total_labor`. The ONLY value that may be compared to the GL maintenance family, because the shop's own hours are payroll in McLeod and are not in that family. Measured July 2026: $314,030.49 against $213,146.89, a 43% difference (§2.3). A comparison built on (a) is wrong by the shop's payroll every month; a per-truck report built on (b) understates what the truck cost. Neither is a correction of the other and no surface may quietly switch between them. | §2.3, measured 2026-09-21 |
| **D-FP19** | **Equipment-type totals come from FleetPal, never from the ledger.** McLeod names the type on 4 of 15 maintenance accounts — $36,781.52 trailer, $3,808.35 truck, and **$178,711.61 (81.5%) equipment-blind** in July 2026, its largest account (Tires, $71,290.62) covering both. FleetPal attributes 100%: all 1,047 July jobs resolved to a tractor or a trailer. So "trucks versus trailers" is a FleetPal answer, the GL family is **not decomposable** by type, and no surface may present a split of it as though it were. The D-FP18 seam also differs by type — labour is 36.5% of trailer cost and 29.8% of tractor cost — so one fleet-wide labour percentage cannot correct it. | §2.3a, measured 2026-09-21 |
| **D-FP17** | **`mcleod_ap_vouchers` has no expense dimension, so FleetPal supplies the classification.** `ap_glid` is the accounts-payable CONTROL account, not the expense account — measured on production 2026-09-21 it is `20000000` on 1,278 of 1,658 rows and null on the other 380, one distinct non-null value in the table. The expense distribution lives on voucher DETAIL rows this stack does not stage, so a voucher header cannot be filtered to the maintenance family at all. Every FleetPal invoice is against a maintenance purchase order, so a voucher matched by number IS maintenance spend on FleetPal's evidence. The integration supplies the dimension McLeod is missing — §2.2's sentence about per-unit cost, arriving again from the other direction. | F9b, measured |
| **D-FP16** | **The invoice number is stored exactly as the vendor entered it.** No trim, no case fold, no zero-stripping, anywhere between the wire and the join. Every one of those is a normalisation that would be indistinguishable at read from a real match, and would turn D-FP15's stated bound back into the guess Q9 rejected. | 0351; F9a |
| **D-FP23** | **FleetPal moves ONE named shelf, only from a start instant, never backwards.** `stock_locations.fleetpal_from` (0621; at most one location per org), set by an admin, ideally the morning after a count. Naming the location answers Q4 for both kinds without the "default location" the schema never had, and keeps the start on maintenance's side of D-FP2. A FleetPal movement dated before it raises IV030 *in the ledger function*, so no window bug can backfill. Measured 2026-11-16: one location, zero movements ever, zero non-zero shelf lines — replaying 1,936 receipt lines and 16,240 part lines from 2025 would print stock bolted onto trucks a year ago as on hand. D-FP11 already says the balance is a count. | F13, 2026-11-16 |
| **D-FP24** | **A FleetPal movement keeps FleetPal's clock.** IV014's ±24 h rule guards a phone's date; a FleetPal row's `occurred_at` is the vendor's `created`. It may be any age back to `fleetpal_from` and is still refused >24 h in the future. Otherwise a sweep outage over a day loses receipts, or tempts a caller to stamp them `now()`. `part_movements.source = 'fleetpal'` marks the row (0621); a null actor cannot, because it also means a removed member. | F13, 2026-11-16 |
| **D-FP25** | **A FleetPal line the shelf cannot take is reported and retried, never forced.** D-INV26 holds for FleetPal: a consumption against an empty shelf is IV010. The sweep re-offers every receipt and part line from the last **7 days** (bounded by `fleetpal_from`) each hour — the derived movement id makes a re-offer free — so a part used before its receipt was swept lands once the receipt does. Older refusals are a counting problem, and a count fixes them. | F13, 2026-11-16 |
| **D-FP26** | **What F13 does not write, measured 2026-11-16.** A fractional quantity (592 of 16,240 part lines, gallons) — the shelf is whole units. A part line with no catalogue part (24 of 661 in 30 days: the VENDOR_HIDDEN quote lines F12 skips). A receipt's supplier: `vendor_location` joins **0 of 4,416** purchase orders to `fleetpal_vendors` and the API has no vendor-location endpoint, so `supplier` stays null and the note carries the PO reference. With no location carrying `fleetpal_from`, nothing moves and the sweep says so. | F13, 2026-11-16 |
| **D-FP27** | **One work order's own bill shows in full; a total still needs its bound.** The Shop's work order drawer (F14) prints FleetPal's line, job and invoice amounts for that ONE order — the vendor's receipt as FleetPal records it, the same figures the roadside repair record already prints (Q-IC12 (a)). Nothing is summed across orders or invoices on it. Narrows D-FP4 the way D-SPU10 did for unit prices; D-FP4 still governs every total. | Owner 2026-11-17 ("we don't see receipts anywhere" → proceed as recommended) |
| **D-FP28** | **A work order's scanned bills are read from FleetPal live, on request, and never stored.** Every purchase-order invoice carries `attachments` (index, filename, content type, a pre-signed link that expires in an hour) in FleetPal's LIVE spec (`/v1/openapi.json`, 174 paths) — not in our September copy (71 paths), which is why Q-IC12 and D-FP27 were ruled believing "the API serves no files". The drawer asks `GET /api/maintenance/work-orders/:id/files` when it opens (one FleetPal call per invoice); a file's bytes pass through `…/files/:invoiceId/:index` — the invoice checked against the org's own staged rows first, the signed link fetched without our key and never sent to a browser. "No bill attached" is said only after FleetPal answered. A frozen copy for the certified roadside record is Q12, not this. | Owner 2026-11-18 ("we can see work order numbers but not the work order, and not whether a receipt is attached… this should be done") | F16 |

---

## 4. Execution protocol — read before executing anything, every session

**Resume ritual:**

1. Read this document top to bottom, then root `CLAUDE.md`, then the `CLAUDE.md` of every package
   the step touches (`apps/web`, `supabase`).
2. Establish reality, never assume it: `git log --oneline -15`, `git branch --show-current`,
   `pnpm verify:live`. The working tree is shared with other sessions — **branch from
   `origin/main`, in a worktree if the tree is dirty**, and re-check the branch before every commit
   and push.
3. Find the first §5 step not marked **DONE**. Check its prerequisites. A missing prerequisite
   means run the fallback written beside it; it never means guess.
4. One step per branch (`claude/<topic>`), PR to `main`, merge after CI. `main` is branch-protected
   (required check `build`); there is no other path.
5. When a step ships, mark it **— DONE `<date>` (migrations NNNN–NNNN)** in place with a "What
   shipped" list and a "Verified by:" naming the gates run. Append dated lines to §8 rather than
   editing adjacent table rows — parallel PRs conflict on rows and never on appended lines.

**Rules for every step here:**

- Migration numbers are **never pinned in advance** — next-numbered at execution.
- Every new table: `org_id`, `enable row level security`, no client policy (deny-all, API-only), an
  entry in `scripts/table-modules.json`, a PGlite matrix printing `RESULT`, and the regenerated
  `supabase/schema.generated.sql` **committed in the same PR** (the check hides inside
  `lint:table-writers`).
- Every service query org-filters itself, asserted via `supabaseRecorder`'s `expectOrgScoped` — the
  API reads with the service role and bypasses RLS.
- `supabaseRecorder` does **not** filter: use function fixtures, or a flat array answers April with
  March's rows.
- **Prove a test can fail.** Mutate the code under it and watch it go red before claiming coverage.
  Two assertions in this programme's sibling plan passed while proving nothing; both times the cause
  was a fixture too uniform to discriminate.
- Vendor payloads at rest are stored whole; nothing PII-shaped reaches logs or `meta`.
- A new job kind joins the closed `JobKind` union (`modules/org/jobs.ts`), registers in
  `queue/handlers/index.ts`, and takes a `KIND_CAPS` entry in `worker.ts` — **cap 1 until FleetPal's
  rate limits are measured**.
- Schedulers run in exactly one process fleet-wide. `docs/WORKER-DEPLOYMENT.md` before adding one,
  and `RUN_SCHEDULERS_IN_PROCESS=false` on every service but `api`.

---

## 5. Steps

Steps **F0–F3** and **F5–F7** need no credential. **F4** is the only step the key gates, and it is
positioned so that everything ahead of it is already merged when the key arrives.

### F0 — Governance — **DONE 2026-09-10** — *no migration*

Canon says FleetPal is planned and operational-not-financial; it does not yet say a collector is
being built or where its plan lives.

- `docs/ARCHITECTURE.md` §2 `fleetpal` row: `— not built` → the module path, the staging tables, and
  a pointer to this plan. The financial-deletion paragraph stays exactly as written.
- `docs/SILVICOM-360.md` §2 FleetPal row: `Planned` → `In build`, pointer to this plan. The ⚠
  paragraph stays.
- `INVENTORY-PLAN.md` §I14: retitle to point here, keeping the 2026-09-09 audit text.
- `docs/FleetPal/SOURCE.md` — a committed note (the spec itself stays gitignored) recording the
  spec's provenance, version `v1`, retrieval date and byte size, on the model of
  `inspections/render/assets/SOURCE.md`.

**⚠ One string in shipped code still carries the deleted contract, found while writing this plan.**
`modules/maintenance/routes/index.ts:124` answers the empty repair-spend page with *"…and the
FleetPal feed awaits its dedup contract."* I0 rewrote the header above it on 2026-09-09 and missed
the user-facing sentence underneath. It is the only place in the product where a **customer** reads
the superseded ruling, and it will read as a promise that maintenance money is coming from FleetPal.
It is corrected in this step, and a test pins the replacement text — the same treatment Q9's ruling
got on the Receive drawer, and for the same reason: a ruling nobody can see from the screen decays.

**Done when:** no canon document describes FleetPal as unstarted, and every one of them points at
this plan. **No document — and no string the product prints — instructs a FleetPal financial
projection.** That is the I0 done-when, re-asserted and widened to code, because this plan is the
first thing that could quietly reintroduce one.

### F1 — The contracts and the field manifest — **DONE 2026-09-10** — *no migration*

`packages/shared/src/fleetpalContract.ts` — Zod schemas for every resource ingested: `Unit`,
`WorkOrder`, `Job`, `JobItem`, `ServiceHistory`, `Meter`, `PMSchedule` + `Interval`, `Part`,
`Vendor`, `Shop`, `Defect`, `Issue`, `Expiration`, `PurchaseOrder`, `POInvoice`, `POReceipt`,
`POReceiptItem`, plus the enums (`OwnershipEnum`, `LineItemTypeEnum`, `MeterTypeEnum`,
`RepairPriorityClassEnum`, `IssueStatusEnum`, `IssuePriorityEnum`, `POReceiptItemTypeEnum`) and the
paginated envelope.

Every schema is `.passthrough()`-tolerant of unknown fields — the vendor reserves the right to add
response fields within v1, and rejecting one would take the feed down for an additive change.

**The spec is gitignored, so a gate cannot read it.** This step therefore also commits
`packages/shared/src/fleetpal/fieldManifest.generated.json` — resource → field-name list, generated
from the spec by a script in `scripts/`, carrying **no descriptions and no VMRS content** (names
only). `lint:fleetpal-contract` asserts every contract schema covers its manifest's fields and names
no field the manifest does not have. Add it to root `package.json` **and** to the `gates` job in
`.github/workflows/ci.yml` by name, with a sibling `"//lint:fleetpal-contract"` comment — a gate in
neither list is not a gate.

**Done when:** `pnpm typecheck` green, the contract test pins each enum's members and the
money/metre units in a comment citing the spec, and `lint:fleetpal-contract` fails when a field is
deleted from a schema (proved by deleting one).

### F2 — Schema and store: credentials, units, and the sync state — **DONE 2026-09-10 (migration 0334)** — *next-numbered migration; the store arrived with it, see §8*

The smallest schema that lets F3's client be exercised end to end.

| Table | Layer | Notes |
|---|---|---|
| `fleetpal_credentials` | infra | `org_id` PK, api key in a secretBox envelope, `enabled`, `last_synced_at`, `base_url` (defaulted, so a sandbox can be pointed at) |
| `fleetpal_sync_state` | infra | `(org_id, resource)` PK, `watermark timestamptz`, `last_run_at`, `last_error`, `rows_seen`. One row per resource in the §2.7 tiers |
| `fleetpal_units` | raw | `(org_id, fleetpal_id)` unique. `number`, `vin`, `name`, `ownership`, `model`, `model_year`, `vmrs_equipment_category` (**code only**), `archived_at`, `updated`; plus nullable `vehicle_id`, `trailer_id`, `match_method` (`vin` \| `number` \| `manual` \| `unmatched`), `matched_at` |
| `fleetpal_webhook_deliveries` | infra | `(org_id, delivery_id)` unique — the D-FP10 idempotency ledger. Prunable |

All RLS-enabled, no client policy. PGlite matrix per table.

**Done when:** the matrices print `RESULT`, `schema.generated.sql` is committed, and
`check-table-modules.mjs` passes with the new `fleetpal` module entries.

### F3 — The client — **DONE 2026-09-10** — *no migration*

`modules/fleetpal/client.ts` (+ `errors.ts`, `units.ts` for conversions). No key needed: it is
tested against fixtures hand-built from the spec's own examples.

- Bearer auth from the secretBox envelope; `X-Api-Key` unused.
- **`next`-following pagination**, never offset arithmetic (§2.7).
- **429 with `Retry-After`** → bounded backoff, and a `KIND_CAPS` of 1 until real limits are seen.
- Error vocabulary: `400` field-keyed validation (`{field: {message, code}}` plus
  `non_field_errors`) — **branch on `code`, never on `message`**, which the spec says may be
  reworded; `401` credential dead; `403` role; `404` no such object *or another company's*; `5xx`
  retry with backoff.
- `money(v)` → decimal, never float. `metresToMiles(v)` → the one conversion site (D-FP9).
- Every request and outcome recorded to a run row so a failed sweep is visible without log-diving.

**Done when:** unit tests cover the pagination walk, a 429 retry, a field-keyed 400, and the two
conversions; and a mutation removing the `next`-follow makes a test fail.

### F4 — The live smoke — **DONE 2026-09-21** — *no migration* — the only step the API key gated

Half a day, the first afternoon the credential exists, and its output is a document rather than a
feature.

1. `GET /status` and one `GET /v1/units?limit=1` — auth and shape.
2. **`GET /v1/webhook-events`** — enumerate the catalogue. The spec names only
   `work_order.completed`; F10 cannot be designed until this list is known.
3. Record real payload fixtures for every resource in §2.7 into
   `apps/api/src/modules/fleetpal/__fixtures__/` (redacted of anything person-shaped) and **replace
   the hand-built ones from F1/F3**.
4. Measure, and write into §8: unit count and how many carry a VIN; how many match ours by VIN,
   by number, and not at all; work-order and service-history row counts and the earliest
   `completed`; parts-catalogue size; whether purchase orders and PO invoices are actually used.
5. Confirm the rate limit empirically and set `KIND_CAPS` from it.

**Done when:** §8 carries those measurements, the fixtures are real, and the webhook catalogue is
written into §2.8. **If FleetPal turns out not to be used for purchasing** (step 4's last item),
D-FP12/D-FP13 are re-opened as a question here rather than built around.

### F5 — Identity resolution — **DONE 2026-09-21** — *no migration*

`modules/fleetpal/unitMatch.ts` — a **pure** matcher: `(fleetpalUnit, ourVehicles, ourTrailers) →
{vehicleId?, trailerId?, method}`. VIN first (normalised uppercase, both sides), `unit_number`
second, `unmatched` third. `vmrs_equipment_category` is a hint, never the decision (§2.6).

Plus `GET /api/maintenance/fleetpal/units` (section-gated) listing matched and unmatched with a
manual-link verb for the 13, writing `match_method='manual'`.

**Done when:** the matcher is covered by tests including a VIN that differs only in case, a unit
number that collides between a tractor and a trailer, and a unit that matches nothing; and
`expectOrgScoped` passes on the read.

### F6 — Schema and ingest: the repair record — **DONE 2026-09-21 (migration 0349)**

The core of the plan. Tables `fleetpal_work_orders`, `fleetpal_jobs`, `fleetpal_job_items`,
`fleetpal_service_history`, `fleetpal_meters`, `fleetpal_pm_schedules` (+ intervals),
`fleetpal_vendors`, `fleetpal_shops` — all `layer=raw`, all storing **VMRS codes only** (D-FP8), all
money `numeric`, all distances stored as received (metres) with conversion at read.

Ingest is **one file per resource family** (the 500-line budget is a hard gate), each watermarked
through `fleetpal_sync_state`, each idempotent on `(org_id, fleetpal_id)` via a set-based UPDATE
RPC — **never a partial `.upsert()`** (`lint:upserts`).

**Done when:** each ingest is proved idempotent by running it twice over the same fixture and
asserting the row count and `updated_at` are unchanged; the watermark advances only on success; and
a deliberately mangled payload is rejected with a named error rather than a 500.

### F7 — Defects, issues, expirations — **DONE 2026-09-21 (migration 0350)**

The bounded-re-read tier (§2.7). `fleetpal_defects`, `fleetpal_issues`, `fleetpal_expirations`.

**Their sync is not a watermark and the code must say so**, in a comment naming the vendor
constraint — otherwise the first maintainer to see three resources syncing differently will
"fix" it. Defects: `is_resolved=false` full + `detected_after=<last run>`. Expirations:
`is_completed=false` full. `Defect.dvirs` is stored as the opaque id array it is, with a comment
that no endpoint resolves it (§2.10.1).

**Done when:** a defect that flips to resolved between runs is picked up by the `detected_after`
half, proved by a fixture pair.

### F8 — The scheduler and the job kinds — **DONE 2026-09-21** — *no migration*

`fleetpal_sync` job kinds joined to the `JobKind` union, registered in `queue/handlers/index.ts`,
`KIND_CAPS` set from F4's measurement (1 until then). One poller in `startAllSchedulers`, after
`docs/WORKER-DEPLOYMENT.md` is checked. Cadence: the repair record hourly, the catalogues daily.

**Done when:** `WORKER-DEPLOYMENT.md` names the new scheduler and its owning service, and the
handler is registered (a kind in the union with no handler is the failure this step exists to
avoid).

### F9 — Per-unit maintenance cost, and the coverage ratio — **split into F9a and F9b, 2026-09-21**

**⚠ This step was written as "no migration" and that was wrong.** The coverage ratio's numerator is
FleetPal's own invoiced total, reached along `work_order → /v1/purchase-orders →
/v1/purchase-order-invoices` (§2.4). F6 staged the repair record, F7 the condition tier, F12 stages
the parts catalogue and F13 reads receipt ITEMS straight into `recordMovement` without staging
them — **no step in F0–F15 ever staged purchase orders or their invoices.** The contracts have been
in `packages/shared/src/fleetpal/purchasing.ts` since F1 and were corrected against the live account
at F4; there was simply no table for the answer to land in. Under D-FP4, that did not make the ratio
a missing extra: it made the cost figure unprintable, and therefore F9 unbuildable as specified.

The alternative — computing the ratio live per request by walking 3,969 purchase orders and 4,010
invoices through an API with a measured p95 of 2.29s per page and no published rate limit (F4) — is
the collector run from a web request, not a read model. So the bridge is built rather than routed
around, and F9 becomes two merges because a `stage_*` function and its caller cannot ship together
(the deploy window; F6 set the precedent and F8 was the other half of it):

#### F9a — the invoice bridge — **DONE 2026-09-21 (migration 0351)**

`fleetpal_purchase_orders` and `fleetpal_po_invoices`, their two set-based `stage_fleetpal_*`
functions, and `modules/fleetpal/ingest/purchasing.ts`. Both resources carry `updated` and both
endpoints take `updated_after`, so both are plain `runIngest` watermarks — the easy tier, unlike
F7's three siblings. **Deliberately not wired into `sweepRepairRecord`**: that line is F9b's.

#### F9b — the read models — **DONE 2026-09-21** — *no migration*

The read model, and the first per-truck repair cost the product has ever been able to print.

- `GET /api/maintenance/units/:kind/:id/maintenance?from&to` — jobs, five-way cost split, labour
  hours, VMRS component (description resolved live per D-FP8), meter at the time, downtime days
  from `started`→`completed`.
- `GET /api/maintenance/fleetpal/coverage?from&to` — the §2.4 bridge: FleetPal invoiced total over
  the GL maintenance family, per month, plus the unmatched-unit count (D-FP14). Reported as a
  **stated lower bound** per D-FP15, counting only the unambiguous single-voucher matches and
  printing the excluded collisions beside it.
- Cost per mile per truck joins `samsara_ifta_jurisdiction_miles`. **It is a maintenance metric on a
  maintenance page** and it does not enter the fleet report (D-FP3).

**⚠ The coverage ratio ships in the same PR as the first cost figure, not after it** (D-FP4). A PR
that prints cost without it does not merge.

**Done when:** the coverage endpoint reproduces, for one month, a hand-computed ratio recorded in
§8; and a test asserts the cost endpoint refuses to answer when coverage cannot be computed.

### F9c — VMRS descriptions, resolved live — *no migration*

F9's description asked for the component "description resolved live per D-FP8" and F9's done-when
did not, so F9b ships the CODE and this step turns it into words. Splitting it is deliberate rather
than convenient: resolving a description means holding a decrypted per-org API key on a READ path
and paying a vendor round trip (p95 2.29s, F4) inside a page render, which is a caching and
key-handling design of its own and not a line in a cost endpoint. A code is useless to a shop
manager, so **this lands before F10**, which is the step that renders the words.

`modules/fleetpal/vmrs.ts` — resolve `/v1/vmrs-*` on demand into a short-lived in-process cache,
render, drop. Nothing persisted, ever: the code is a fact about a repair we performed and the
English is licensed TMC material whose distribution tier the owner declined on 2026-09-10 (D-FP8).

**Done when:** a component code renders as words on the unit's maintenance file; nothing writes a
description to any table (asserted, not assumed); and a vendor failure degrades to the bare code
rather than to an error — a repair report that cannot say "ALTERNATOR" must still say "013".

### F9d — The roll-up: per-period, per-type, fleet-wide — *migration likely*

F9b answers **one truck, one window, one total**. That is the unit's file and it is not a report:
"weekly, monthly and yearly expenses for each truck" and "trucks versus trailers" are both a loop
over that endpoint today, and twelve calls each recomputing a monthly coverage bound is not a
report. Nothing in F0–F15 covered this, which is the same gap F9a found one layer down.

- `GET /api/maintenance/fleetpal/rollup?from&to&bucket=week|month|year&kind=tractor|trailer|all` —
  per-unit rows bucketed by period, with **both D-FP18 values on every row** (operational and
  external) and the type split from D-FP19. Paginated: 208 units × 12 months is 2,496 rows and
  PostgREST caps a response at 1,000 whatever `.limit()` says.
- The fleet-wide total per bucket, beside the GL maintenance family for the same months — the
  reconciliation this collector exists for. **The comparison uses the EXTERNAL value only**
  (D-FP18), and the page says so where the reader can see it, not in a tooltip.
- **⚠ The coverage bound stays MONTHLY.** A weekly bucket sits inside a month and inherits that
  month's bound; it does not get a bound of its own, because the GL is a monthly grain and a weekly
  denominator does not exist. A week therefore prints its month's "at least X%", labelled as the
  month's. **Q10** below records the alternative.
- **⚠ A yearly bucket is gated by the LEDGER, not by FleetPal.** FleetPal holds 21 months from
  2025-01-01; `mcleod_gl_totals` held 8 (2025-12 → 2026-07) when this was written. D-FP4 refuses any
  window touching an unswept month, so a calendar year is unanswerable until the sweep runs forward.
  That is the rule working, and the page must say *which month* is missing rather than returning a
  bare 409 the reader cannot act on.
- Whether this needs a migration is a measurement, not a guess: 12,783 service-history rows is small
  enough to aggregate live, and the first thing this step does is measure the query rather than
  reach for a rollup table. A materialised total is a second source of truth (D-FLEET9) and is only
  worth it if the live read is actually slow.

**Done when:** a month's fleet-wide external total reconciles to the July figures in §2.3 within the
seam D-FP18 names; a tractor/trailer split reproduces §2.3a; a weekly bucket names the month whose
bound it carries; and a window touching an unswept month says which month rather than 409-ing blind.

### F10 — Web: the unit's maintenance file — *no migration*

On `/shop/units/:kind/:id` (the surface exists): repair history, cost split, downtime, open defects,
PM due, expirations. Plus non-nav children under `parent: "maintenance.units"` for the work-order
detail. **No new nav row** — I4's ruling fixes the group at six.

The coverage ratio is on the page beside the money, not behind a tooltip. Per
`finance-is-a-fleet-report` register rules: plain word leads, industry term in the hover, one table
per page, everything paginates.

**Done when:** driven end to end under `preview:local` with Playwright route mocks — **raw JSON in
`route.fulfill`, never `{ok,data}`** — with no console errors, and screenshots in the PR.

### F11 — PM due, defects and expirations as worklists — *no migration*

Feeds `vehicles.next_pm_due_odometer` / `next_pm_due_at` — dead since 0099 — from
`fleetpal_pm_schedules` intervals against the latest meter. **Through the roster module's exported
writer, not `.from("vehicles")`** (D-FP2); if roster has no such writer, this step adds one to
roster in its own PR rather than reaching across.

**Done when:** a truck with a schedule 500 miles from due shows as due-soon, and one with no
schedule shows nothing rather than zero.

### F12 — The parts catalogue sync — *next-numbered migration*

> **2026-10-27 — owner ruling: shop inventory comes from FleetPal.** This step is how the shop's parts
> get in — there is no CSV import and no one-at-a-time entry at scale planned elsewhere. It was asked
> as Q-DE4 in `DRIVER-EQUIPMENT-AND-UNIT-TAGS-PLAN.md` by mistake and moved here (that plan's §0 draws
> the line: truck inventory is Silvicom's alone and never synced). Whether FleetPal also supplies
> quantities and locations — and so what remains of `INVENTORY-PLAN.md` D-INV10 — is this plan's to
> settle before F12 is built.

`parts` gains `fleetpal_id` (nullable, unique per org where not null) — an **additive column on a
maintenance-owned table**, so it ships in a `maintenance` PR, and the sync calls `createPart` /
`updatePart` (D-FP2). Also needs a unit-of-measure mapping: ours is 8 values (`each`…`pound`),
FleetPal's is 22 and metric-heavy (`bx`, `cs`, `disp`, `ea`, `m`, `L`, `hr`, `cm`, …). The mapping
is a table in `shared` with an explicit `unmapped` outcome, never a silent default to `each`.

`serialized_part` maps onto our asset/stock seam: a serialized FleetPal part is an **asset type**
candidate, not a stock line. Flag it; do not auto-create.

**Done when:** a part renumbered in FleetPal updates in place rather than duplicating (the reason
`fleetpal_id` exists), and an unmappable unit of measure surfaces as `unmapped` on the part rather
than as `each`.

### F13 — Receipts in, consumption out — *no migration*

D-FP12 and D-FP13, both through `recordMovement`:

- `POReceiptItem` type `RECEIVE` → a `received` movement, `unit_cost` = `price`, `supplier` = the
  vendor, id derived deterministically from the receipt-item id. `CANCEL` lines are **not**
  movements — they reduce what is on order, which is FleetPal's business, not the shelf's.
- `JobItem` type `PART` → an `issued` movement carrying `work_order_ref` (the
  `reference_number` humans hold), `unit_cost`, and the `vehicle_id`/`trailer_id` from F5.

**Which location?** A movement is about a `(part, location)` pair and FleetPal names no location.
The org's default stock location is used and **the drawer/ledger says the row came from FleetPal**,
so a technician can see why a shelf moved without anyone touching it. If an org has more than one
stock location this is a question, not a guess — recorded as **Q4** below.

**⚠ This step is where a double-count would enter the shelf.** The derived-id idempotency is the
whole defence, and the test that proves it — running the ingest twice and asserting one movement —
is the point of the PR, not an extra.

**Done when:** two runs over the same fixture produce one movement; a `CANCEL` line produces none;
and D-INV11 is re-asserted in the module header (no part cost reaches Finance).

### F14 — The meter push — *no migration*

Samsara odometer → `POST /v1/meters`, monotone, canonical units, out-of-order rejections treated as
expected (§2.11). Gated behind an env flag **default off**, because it is the first write we make
into a vendor system.

**Done when:** a rejected out-of-order reading is recorded as skipped rather than retried, and the
flag defaults off in `env.ts`.

### F15 — Webhooks — *no migration*

Subscribe to the events F4 enumerated. Verification, dedupe and ordering exactly per D-FP10/§2.8.
The secret is stored in the secretBox envelope in the same operation that creates the subscription —
it is returned once and is otherwise unrecoverable.

**Done when:** a forged signature is rejected, a replayed `X-Fleetpal-Delivery` is a no-op, and an
out-of-order retry does not overwrite newer state — each proved by a test, and each mutation-checked.

---

## 6. Questions and assumptions

### 6.1 Answered

| # | Question | Answer | Decision |
|---|---|---|---|
| Q1 | Does per-truck FleetPal cost enter Finance? | **No.** Maintenance section only, with the coverage ratio. Owner, 2026-09-10. | D-FP3, D-FP4 |
| Q2 | Do we license VMRS to show descriptions? | **No.** Store codes, resolve descriptions live, never persist. Owner, 2026-09-10. | D-FP8 |
| Q3 | What does "upload the inventory we have in FleetPal" bring? | **The catalogue.** FleetPal has no quantity; the opening balance is a count. Owner, 2026-09-10. | D-FP11 |
| Q5 | Is VIN a viable match key? | **Yes** — 200/207 tractors, 228/234 trailers. Thirteen active units fall back to unit number. Measured 2026-09-10. | D-FP7 |
| Q6 | Does the collector need a roster column? | **No.** `fleetpal_units` carries the mapping. | D-FP7 |
| Q7 | Is FleetPal actually used for purchasing, or only for work orders? | **Used, heavily.** 3,969 purchase orders, 4,010 invoices, 1,077 receipts and 1,936 receipt items on the live account; 2,899 of the POs name a work order. Measured F4, 2026-09-21. | D-FP12, D-FP13 hold |
| Q8 | Does FleetPal hold enough history to be worth a backfill, and from when? | **Yes — from 2025-01-01.** 5,264 of 5,295 work orders are completed, the earliest on 2025-01-01, 3,008 in 2025 and 2,256 in 2026. A full walk is 21 months. Measured F4, 2026-09-21. | — |
| **Q4** | Which stock location does an ingested movement land in when an org has more than one? | **(c) for receipts, (a) for consumption** — the plan's own recommendation, ruled by the owner on **2026-09-21**. A receipt has a real physical destination and guessing it puts stock on the wrong shelf, so it waits for a shop→location mapping; a consumption is a decrement whose location matters less than its existence, so it lands in the org's default location with the row labelled FleetPal-sourced. **Unblocks F13.** | D-FP12, D-FP13 |
| **Q9** | With `Vendor.code` populated on 1 of 761 vendors (F4), how does the coverage ratio join FleetPal invoices to `mcleod_ap_vouchers`? | **(a), stated as a bound** — ruled by the owner on **2026-09-21**. The join is on the invoice number ALONE and the answer is reported as "at least X%", said in those words on the page and not only in a tooltip. (b)'s normalised vendor-name comparison is the same class of guess D-FS5 bans for McLeod's free-text units, and (c) is right but waits on somebody outside this repo — nothing stops it happening later, and a populated `code` upgrades this to an exact figure with no code change beyond the join. **Unblocks F9.** | D-FP4, D-FP15 |
| **Q10** | A weekly bucket has no coverage bound of its own — the GL is monthly. What does a weekly row print? | **(a)** — the containing month's bound, labelled as the month's. Taken on **2026-11-16** when the owner said to proceed with building the plan's remaining steps; (a) was the plan's recommendation and the text of F9d already. | F9d |
| **Q11** | The Vehicles list's "Next PM due" column needs `pmStatus`'s verdict, but `vehicles` held only the due point, and "can't tell" was written NULL like "no schedule". What does the column read? | **(d)** — a `vehicles.next_pm_verdict` column (`overdue`/`due`/`ok`/`unknown`, NULL = no schedule), written by F11's `projectPmDue` from the same judged schedules (`truckPmVerdict`, shared), read by the list. Three merges' worth of order in two PRs: migration 0628 + the shared rule, then the writer and the column once staging reports 0628 current. Owner, **2026-11-17** ("proceed as recommended"). | Q11 |
| **Q12** | D-FP28 reads a work order's scanned bills live. Should certifying a roadside repair freeze a copy, so the certified 396.9(d) record cannot change under it? | **(a)** — ruled by the owner on **2026-11-18**: at certification, copy each file on the accepted work order's invoices into document storage beside the rendered record (append-only, evidence rules). Not (c), a nightly copy of every bill. Step F16c. |
| **Q13** | Our spec copy (71 paths) was 100 endpoints behind FleetPal's live one. Refresh it, and model the 28 fields that surfaces? | **(a)** — ruled by the owner on **2026-11-18**. Done in F16b: all 28 optional, none stored. |

### 6.2 Open

| # | Question | Candidates | Recommendation |
|---|---|---|---|

### 6.3 Assumptions — each retired by the step that needs it

| # | Assumption | Retired by | Fallback if false |
|---|---|---|---|
| A1 | The key carries a role that may read work orders, jobs, job items and service history | F4 | keys are per-user and carry that user's role; ask support to reissue at a higher role |
| A2 | FleetPal's unit numbers match ours closely enough that the 13 VIN-less units resolve by number | F5 | the manual-link verb, which is in F5 anyway |
| A3 | Vendor invoice numbers in FleetPal match those in `mcleod_ap_vouchers` closely enough to measure coverage | F9 | report coverage as a **bound** ("at least X%") rather than a point estimate, and say so on the page |
| A4 | Rate limits allow an hourly delta sweep of the whole repair record | F4 | lengthen the cadence; the watermark design does not change |

---

## 7. Out of scope

- **Anything financial.** No projection into `financial_entries`, no dedup key, no per-truck cost in
  the fleet report. D-FLEET1/2/8 stand (D-FP3).
- **DVIR capture** — FleetPal exposes defects but no DVIR endpoint (§2.10.1). Any DVIR surface comes
  from our own driver app.
- **Writing work orders into FleetPal.** This collector reads; the only write is the meter push
  (F14), and that is behind a flag.
- **Customers, sales orders and customer invoices** (`/v1/customers`, `/v1/sales-orders`,
  `/v1/customer-invoice*`) — Silvicom does not sell shop work to third parties. Left unread rather
  than half-modelled.
- **VMRS as a product feature** (browsing the code tree, coding our own repairs). D-FP8 confines
  VMRS to display-time resolution.

---

## 8. What shipped

- **2026-09-10 · Plan written.** The spec read end to end (71 endpoints, filter matrix in §1.5),
  four owner rulings recorded as D-FP3/D-FP4/D-FP8/D-FP11, production measured (§1.4). Nothing
  built. The next step is **F0**, and it needs no credential.

- **2026-09-10 · F0 DONE — governance, and the stale sentence a customer could read.**
  `docs/ARCHITECTURE.md` §2 and `docs/SILVICOM-360.md` §2 now name the module, its planned tables,
  D-FP2's write rule and D-FP3's operational-cost ruling; `INVENTORY-PLAN.md` §I14 is struck through
  and points here, keeping its 2026-09-09 audit as the record of why the split was right. Only F13
  remains I14's business.

  **The finding this step existed for.** `modules/maintenance/routes/index.ts` told users *"the
  FleetPal feed awaits its dedup contract"* — written 2026-08-27, falsified 2026-09-03 by D-FLEET2,
  and still on screen on 2026-09-10. I0 rewrote the module header directly above it on 2026-09-09
  and missed the string underneath, because the header is read by us and the sentence is read by the
  shop. It is the only place in the product where a customer reads a ruling, which is what makes it
  worth three assertions rather than a quiet edit.

  **Two of those assertions are opposite halves of one claim**, and either alone is passable by a
  wrong sentence: *"says the ledger is the only door, now that FleetPal is not a second one"* would
  pass against a sentence that silently drops FleetPal, and *"never revives the dedup contract
  D-FLEET2 deleted"* would pass against one that mentions FleetPal while still promising money from
  it. Only together do they say what the ruling says.

  **`docs/FleetPal/SOURCE.md` is now tracked, and the gitignore pattern had to change to allow it.**
  `!docs/FleetPal/SOURCE.md` under `docs/FleetPal/` does nothing — git does not descend into an
  excluded directory, so the negation never fires and the file stays untracked with no error. The
  pattern is `docs/FleetPal/*` (contents, not the directory), verified with `git check-ignore -v`
  before and after. The 830 KB spec is still ignored; only our own note is committed, and it records
  the byte size and endpoint count that are the spec's only usable fingerprint — `info.version: v1`
  is held constant by the vendor across additive changes and identifies no snapshot.

  **Mutation proofs, two, both restored:** restoring the old sentence failed *"says the ledger is the
  only door, now that FleetPal is not a second one"* and *"never revives the dedup contract D-FLEET2
  deleted"*; making the reason unconditional failed *"stays silent once the ledger holds repairs,
  rather than explaining a number that is there"*.
  **Verified by:** `pnpm test` (every unit suite and all matrices, "All suites passed"),
  `pnpm typecheck`, `pnpm lint`, `lint:migrations`, `lint:rls`, `lint:boundaries`,
  `lint:table-writers`, `lint:surfaces`, `lint:upserts`, `lint:secrets`, `check-file-size.mjs`,
  `check-comment-claims.mjs`.

  ⚠ **A worktree trap cost fifteen minutes and is now in the setup memory.** `pnpm --filter
  @fuelguard/shared build:rn` prints *"No projects matched the filters"* and **exits 0** — the
  packages were renamed to `@silvicom/*` at the re-founding. The only visible symptom was the
  `telematics-coverage-buckets` matrix reporting *"NO RESULT REPORTED - did not execute"* while
  every other matrix passed. Read the name out of `package.json` rather than typing it.

  **Next: F1** — the contracts and the field manifest. No credential needed.

- **2026-09-10 · F1 DONE — the contracts, the manifest, and a gate built the opposite way to its
  neighbour.** `packages/shared/src/fleetpalContract.ts` re-exports four files under
  `fleetpal/` — `primitives` (the wire conventions), `equipment`, `repair`, `purchasing` — covering
  **18 resources and 16 vocabularies**. Split by the vendor's own seam rather than by the 500-line
  budget, so "why is the odometer 663 million" has one place to be answered.

  **The gate reads a generated manifest, and that indirection is the whole design.** `docs/FleetPal/`
  is gitignored, so the spec is in every working tree and **no CI checkout**. A gate reading it
  directly would find nothing and pass **by skipping**, on every run — which is precisely the ten
  days `lint:wsdl` spent crashing on a stale path with nobody able to notice. So
  `gen-fleetpal-manifest.mjs` runs by hand beside a tree that has the spec and commits
  `fieldManifest.generated.json` (729 lines, field NAMES only — no vendor prose, no VMRS text per
  D-FP8), and `check-fleetpal-contract.mjs` compares that against the schemas. Both files are in CI.
  `lint:fleetpal-contract` is in `package.json` **and** in the `gates` job of `ci.yml`, added in this
  same PR, because root `CLAUDE.md`'s rule is that a gate in neither list is not a gate.

  **⚠ THE ASSERTION THIS STEP EXISTS FOR IS A PAIR, AND EITHER HALF ALONE IS WRONG.** The vendor
  adds response fields and enum members inside v1 and instructs consumers to ignore what they do not
  recognise — so every object is `z.looseObject` and every vocabulary is `z.string()` with a
  separate `const`. A `z.enum` would turn a change they told us to expect into an outage; but
  tolerance alone is indistinguishable from not caring. So the contract test pins *"accepts a
  work-order status nobody has written a branch for"* **and** *"pins every vocabulary against the
  manifest, so an added member is noticed rather than swallowed"*. The parser accepts the unknown
  member; the gate makes somebody look at it.

  **Three findings while writing it.** (a) `FLEETPAL_INTERVAL_TYPES` was `[...FLEETPAL_METER_TYPES,
  "TIME"]` — tidier, and unpinnable, because the gate reads these consts as source text. A
  spread-built vocabulary is exactly the one that silently gains a member, so it is written out with
  a comment saying why. (b) `z.number().finite()` is **deprecated in zod 4**, where a bare
  `z.number()` already rejects `NaN` and `Infinity` — measured, and now pinned by a test rather than
  remembered. (c) `lint:shared-contracts` gained `packages/shared/src/fleetpal` to its
  `VENDOR_PARSER_MODULES`: D-SEP11's converse says a browser app may import these TYPES and never
  the parsers, which is the rule that took `efs_transactions` off PostgREST.

  **A wrong number in a comment, caught by its own test.** The header claimed a truck at 412,000
  miles reads 663,000,000 metres. It reads **663,049,728**; 663,000,000 is 411,969. Corrected in
  both places, and the test now also pins that the vendor's own example bound — "must be greater
  than or equal to 412000" — is **256 miles**, because reading a metre bound as miles produces a
  plausible limit that is nothing of the kind.

  **Mutation proofs, five, each restored:** deleting `total_labor_hours` from the service-history
  schema failed the gate's coverage check; shortening `FLEETPAL_RECEIPT_ITEM_TYPES` to drop `CANCEL`
  failed its enum check; and `--self-test` proves all three detectors fire (a vendor-added field, a
  field name invented on our side, a vendor-added enum member) plus that a clean tree stays clean.
  **Verified by:** `pnpm test` ("All suites passed", 1,997 PASS lines), `pnpm typecheck`, `pnpm lint`,
  `lint:fleetpal-contract`, `lint:shared-contracts`, `lint:boundaries`, `lint:comment-claims`,
  `lint:filesize`, `lint:secrets`, `lint:codegen`.

  ⚠ **A second environmental failure, same class as F0's.** `apps/web` typecheck failed on
  `Cannot find module '@silvicom/qr'` — the I10 merge added a workspace package this worktree had
  not linked. `pnpm install --frozen-lockfile` fixed it in 1.4s. **Re-install after every merge you
  rebase onto**, not only at worktree creation.

  **Next: F2** — the schema (credentials, sync state, `fleetpal_units`, webhook deliveries). Still
  no credential needed.

- **2026-09-10 · F2 DONE (migration 0334) — the collector's ground, and a cascade defect the matrix
  caught before it shipped.** Four tables: `fleetpal_credentials` (the key **sealed** with
  `secretBox`, org+purpose AAD — a step up from `efs_soap_credentials.soap_password` and
  `integration_credentials.samsara_api_token`, both plaintext behind "service role only", and cheap
  here because nothing legacy has to be migrated), `fleetpal_sync_state`, `fleetpal_units` and
  `fleetpal_webhook_deliveries`. All four RLS-on with no client policy. `supabase/tests/
  fleetpal-collector.test.mjs` — **66 assertions, 0 failed**.

  **⚠ THE DEFECT THIS STEP'S MATRIX EXISTS FOR, found in the first draft.** `vehicle_id uuid
  references vehicles(id) **on delete set null**` is the obvious action and it is wrong in the
  direction that matters. `set null` performs an UPDATE as its FK action; that update is evaluated
  against `fleetpal_units_match_agrees`; and `match_method='vin'` with no match attached violates
  it — so the DELETE is refused with 23514 and **a vehicle becomes undeletable the moment a FleetPal
  unit resolves to it**. A collector reaching back to constrain a core module is the exact inversion
  D-FP2 exists to prevent, and **no gate sees it**: the migration is valid, the constraint is
  correct, and the interaction only appears when something tries to delete a truck. It is the
  `merge_driver` cascade trap arriving through a check constraint instead of a missing branch.

  `on delete cascade` ships, and it is right on its own terms rather than merely working: a vehicle
  with any history cannot be deleted at all (`fuel_transactions` and `financial_entries` are ON
  DELETE RESTRICT), so a deletable one is a row created in error — and the vendor's unit still
  exists, so the next sweep re-stages it as `unmatched` and it reappears in F5's worklist.
  Self-healing, and it loses nothing that was true. The assertion pins the **property** (deleting a
  truck must succeed, and leave nothing claiming to be matched to it) rather than the mechanism.

  **IV012 arrives for the fourth time, and is CALLED rather than copied.** Neither `vehicles` nor
  `trailers` carries an `(id, org_id)` unique constraint, so `references vehicles(id)` is satisfied
  by another carrier's truck — here that would attribute one carrier's repair cost to another's
  equipment. 0333's `inventory_holder_is_ours` already asks exactly this question, so
  `guard_fleetpal_unit_match` calls it with `p_location => null` and `p_active => false`. The active
  flag is off deliberately: **a repair from March belongs to the truck that was running in March**,
  whatever its status today.

  **A row may not say one thing and mean another.** `fleetpal_units_match_agrees` refuses
  `unmatched` with a truck attached and refuses a named method with nothing attached — both parse,
  both store, and both would make the unmatched count either under- or over-report. That count is
  the one number whose job is to say how much of the fleet the report is missing (D-FP14).

  **Four gates refused the first commit, each correctly.** `lint:rls` wanted `fleetpal` in
  `MODULE_SECTIONS` (added as `null` — a collector with no client-facing section, so a role-named
  policy here would need a waiver by construction); `lint:table-access` wanted a
  `-- raw-access-waiver` because a `.sql` file has no module directory and the gate cannot tell that
  the migration owns the table it references; `lint:matrix-exit` wanted `await db.close()` before
  the RESULT line; and `lint:table-writers` wanted the regenerated `schema.generated.sql` committed
  in the same PR. **154 tables, 167 functions, 6,379 lines** after this migration.

  **Mutation proofs, three, each restored:** dropping the IV012 trigger failed all three cross-org
  assertions; reverting to `on delete set null` failed all three delete assertions; neutering
  `match_agrees` failed all three row-consistency assertions.
  **Verified by:** `pnpm test` ("All suites passed"; `Matrix fleetpal-collector 66 passed, 0 failed`),
  `pnpm typecheck`, `pnpm lint`, and `lint:migrations`, `lint:migration-ordering`, `lint:rls`,
  `lint:table-writers`, `lint:table-modules`, `lint:table-access`, `lint:boundaries`, `lint:upserts`,
  `lint:matrix-exit`, `lint:comment-claims`, `lint:fleetpal-contract`, `lint:secrets`.

  **⚠ DEVIATION, AND IT MADE THE STEP BIGGER: F2 SHIPS THE STORE AS WELL AS THE SCHEMA.** The step
  as written was schema only, and CI refused it — `lint:table-producers`: *"4 table(s) have no
  producer anywhere"*. Its waiver list is **empty**; the ratchet has been fully paid off, so adding
  four entries would have been its first regression, and the gate is right that schema nothing
  writes "is not infrastructure, it is a promise nobody is keeping". So `modules/fleetpal/` arrives
  here — `credentials.ts`, `syncState.ts`, `units.ts`, `deliveries.ts`, an `index.ts` stating
  D-FP2/D-FP3 in the module header, and 21 assertions. **F3's step text is unchanged**; it gains the
  HTTP client on top of a store that already exists.

  **Three assertions in that store, each guarding a write that would look completely successful:**
  (a) **`stageUnit` never touches the resolution.** If the nightly sweep wrote `match_method` along
  with the vendor's fields, every unit a person had linked by hand would revert to `unmatched` once
  a night, invisibly, and the only symptom would be a per-unit cost report that got emptier.
  (b) **A failed sweep does not advance the watermark** — advancing past a window we never processed
  loses whatever changed in it and looks perfectly healthy doing so. (c) **A window position is not
  written as a watermark**: `defects` and `expirations` have no `updated` field at all, so their
  `detected_after` position is about when a thing was CREATED, and read back as a watermark it would
  skip every defect that resolved after the last sweep.

  ⚠ **Three more gates and one repo-wide test refused the work before it was right, and I had run
  only thirteen of the thirty-eight.** `lint:table-producers` (above), `lint:table-writers` (the
  four writer pairs go in `scripts/table-writers.json` in the same PR), and `envCasts.test.ts`,
  which forbids `{ … } as unknown as Env` in a test — the cast type-checks and then hands the code
  an object missing every key it did not mention, which `loadEnv` can never return. `testEnv()` is
  the sanctioned builder. **Run all 38 by name from `package.json`, not a chosen subset** — and note
  `for g in $ALL` does not word-split in zsh, so a loop over an unquoted variable runs one gate
  called "everything" and reports it as a single FAIL.

  **Mutation proofs, six in total.** Three against the migration (above) and three against the
  store, each restored: `stageUnit` writing `match_method` failed *"never touches the resolution, so
  a nightly sweep cannot unmatch what a person linked"*; `recordFailure` also setting a watermark
  failed *"leaves the position untouched when a sweep fails"*; `advance` writing a window position
  into `watermark` failed *"writes a watermark and a window position to DIFFERENT columns"*.

  **Next: F3** — the client (pagination, backoff, the vendor error vocabulary). Still no credential
  needed; it is tested against fixtures until F4 replaces them with recorded ones.

- **2026-09-10 · F3 DONE — the client, and the four ways a sweep loses data without leaving a
  trace.** `client.ts` + `errors.ts`, **21 assertions**, no credential used: the fetch is injected
  and every fixture is shaped from the vendor's documented examples, so F4 is a substitution rather
  than a rewrite.

  **⚠ 1. `walk()` FOLLOWS `next` AND NEVER COMPUTES AN OFFSET.** The vendor orders results
  newest-first and warns that rows added mid-walk shift items between pages, so `?offset=` both
  SKIPS and REPEATS rows — silently, and in proportion to how busy the shop is, which is exactly
  when the sweep matters. The assertion is on the REQUEST: the second url must be the one the vendor
  handed back verbatim, and no url the client builds may carry an `offset`. It also refuses a `next`
  it has already served and stops at a page guard — a proxy rewriting `next` to point at itself
  would otherwise hold a scheduler tick open for ever, and the symptom would be "the sync stopped"
  with nothing in the logs.

  **⚠ 2. A 429 IS AN INSTRUCTION, NOT A FAILURE**, and `Retry-After` **wins over our own curve** —
  they know their limiter. Everything else backs off exponentially from one second, bounded, because
  an endpoint failing for ever is a configuration problem and looping on it is how one org's sweep
  starves every other org's.

  **⚠ 3. A 400 IS NEVER RETRIED.** The same body fails identically for ever; a retry loop on a
  validation error is an outage that presents as a slow sync. Nor is a 401 or a 403: keys carry
  their issuing user's role, so both are support tickets, and retrying them just spends the rate
  limit. `retryable` is a property of the error kind, which is what made all three provable by
  mutating one line.

  **⚠ 4. EVERY REQUEST IS DEADLINED.** `fetch` without a signal waits for ever.

  **A near-miss worth recording: `Number("Wed, 10 Sep 2026 …")` is `NaN`.** `Retry-After` is
  documented as seconds but HTTP permits an HTTP-date and a proxy may send one, so a
  `Number(raw) ?? 0` would have become a **zero-second wait** — hammering the very endpoint that had
  just asked us to slow down, at the moment it was least able to take it. `parseRetryAfter` tries
  seconds, then `Date.parse`, then falls back to a real 30-second pause, and the assertion covers
  all three.

  **Two other refusals, each because losing information is worse than failing.** A `4xx` body that
  is not JSON — a proxy's HTML error page — must not throw while parsing, or a diagnosable 401
  becomes an unexplained crash; the status survives. And a 200 whose body fails the contract is a
  **validation** error rather than a retry: it is our bug or a vendor change, and neither is fixed
  by asking again.

  **Branch on `code`, never on `message`** — the vendor says codes are stable and messages "may be
  reworded", so `FleetpalError.codes` carries the field-keyed codes and nothing reads a message
  except to show a person. A test also pins that the api key never reaches `client.log`, which is
  written to `fleetpal_sync_state.last_error` and read by an operator.

  **Mutation proofs, four, each restored:** paging by offset failed *"follows `next` and never
  computes an offset"*; making `rate_limit` non-retryable failed *"waits the time a 429 asks for,
  then resumes"*; making everything but `auth` retryable failed *"never retries a 400 — the same
  body fails identically for ever"*; and a zero fallback in `parseRetryAfter` failed *"does not turn
  an unreadable Retry-After into a hot loop"*.
  **Verified by:** all 38 `lint:*` gates by name, `pnpm test` ("All suites passed"), `pnpm typecheck`.

  **F0–F3 are done and the credential is still not needed.** Next is **F4**, the live smoke, which
  is the one step that is: enumerate `GET /v1/webhook-events`, record real fixtures over these, and
  measure the match rate and the rate limit.

- **2026-09-21 · F4 DONE — the live smoke, and the five things a document could not have told us.**
  `apps/api/src/scripts/fleetpalSmoke.ts` (`pnpm --filter @silvicom/api fleetpal:smoke`), read-only,
  94 requests, no writes. Evidence in `docs/FleetPal/smoke-runs/<stamp>/` (gitignored); redacted
  fixtures for sixteen resources now in `apps/api/src/modules/fleetpal/__fixtures__/`.

  **The account, measured.** `GET /status` 200 with no key; the key authenticates and A1 holds — it
  reads every resource in §2.7. One shop (Silvicom, Inc, labour rate $95/h).

  | Resource | Rows | | Resource | Rows |
  |---|---:|---|---|---:|
  | units | 474 | | parts | 7,452 |
  | work-orders | 5,295 | | vendors | 761 |
  | jobs | 12,861 | | shops | 1 |
  | job-items | 35,121 | | purchase-orders | 3,969 |
  | service-history | 12,783 | | purchase-order-invoices | 4,010 |
  | meters | 135,631 | | purchase-order-receipts | 1,077 |
  | pm-schedules | 1,037 | | purchase-order-receipt-items | 1,936 |
  | defects | 604 | | issues | 298 |
  | expirations | **0** | | | |

  **1. Three contracts were wrong, and each would have failed on the first real page.**
  `PurchaseOrder.payable_to` and `POInvoice.payable_to` were typed as required where the spec says
  `nullable` and the server says null 81.5% of the time. `Part.type` is declared `integer` by the
  spec and answers the string `"VENDOR_HIDDEN"` — a vendor/spec divergence, not our misreading, now
  accepted as either with `FLEETPAL_PART_TYPES` recording what was observed. And
  `GET /v1/webhook-events/` **is not the `count`/`next`/`previous` envelope**: the catalogue ships
  whole in a bare `results` array, which F1 modelled not at all and the probe's first run assumed
  wrongly. `fleetpalWebhookEventSchema` and `fleetpalWebhookEventListSchema` now exist, and
  `WebhookEvent` is the manifest's nineteenth resource.

  **2. The gate cannot see a field the spec never had, so the probe now measures it.** Five
  resources send fields the document does not declare: `Unit` (`status`, `domicile`, `division`,
  `division_data`, `vmrs_equipment_category_data`), `JobItem` (`technician` — §2.10.2 is corrected
  above), `PMSchedule` (`most_urgent_percent`, `most_urgent_status`, `most_urgent_type`) and
  `Vendor` (`archived`). `lint:fleetpal-contract` compares schemas against a manifest generated from
  the spec, so it catches a field the spec has and we missed and is **structurally blind** to the
  reverse; `z.looseObject` then accepts it in silence. The probe reports `undeclared:` per resource,
  which is the only place the live payload and the manifest meet.

  **3. Identity: 415 by VIN, 11 by number, 48 unmatched** — against the full roster of 517 rows (235
  active + 37 retired vehicles, 221 active + 24 retired trailers). 464 of 474 units carry a VIN, all
  474 carry a number, none is archived. A2 holds: the number fallback resolves 11 of the 59 the VIN
  misses. The 48 are mostly sold or superseded units (`"494 - old"`, `"183 - SOLD"`), which is the
  reconciliation §2.6 said somebody could finish in an afternoon.

  ⚠ **FleetPal's unit list is not one row per truck.** Eight VINs appear **twice** and eight numbers
  appear twice — an old record and its replacement, both live. `fleetpal_units` is unique on
  `(org_id, fleetpal_id)` and not on `vehicle_id`, so 0334 already permits this; **F5's matcher must
  not assume 1:1 and F9's per-unit cost must SUM across every `fleetpal_units` row for a vehicle**,
  or it will report half the repair spend for eight trucks and nobody will see the seam. Ten units
  have no VIN at all and resolve by number or not at all.

  **4. The coverage bridge needs a ruling before F9 — Q9 above.** `payable_to` null on 81.5% of
  invoices (join on `coalesce(payable_to, vendor_location)`), and `Vendor.code` — the vendor's own
  suggested accounting-system key — populated on **1 of 761**. 2,899 of 3,969 POs name a work order,
  so the FleetPal half of the chain is sound; it is the McLeod half that has no exact key.

  **5. The rate limit cannot be measured, so the cap stays 1.** 94 sequential requests, zero 429s,
  and **no limiter headers of any kind** — the client now records `retry-after`, `x-ratelimit-*` and
  `ratelimit-*` per request and all 94 came back empty. Latency p50 1.64s, p95 2.29s, max 2.68s. A4
  is neither confirmed nor refuted: an hourly sweep is comfortable at these latencies, and with no
  published limit the `Retry-After` path in F3 remains the whole defence. F8 keeps `KIND_CAPS` at 1.

  **Also worth having.** Q7 and Q8 are answered above (purchasing is used heavily; history runs from
  2025-01-01, 3,008 work orders completed in 2025 and 2,256 in 2026). Work-order `updated` spreads
  across 2025-03…2026-09 rather than clustering on an import date, so the `updated_after` watermark
  of §2.7 is meaningful on real data. `job-items` takes a `unit` filter, which F9 can read per truck
  instead of walking 35,121 rows. Unit `status` is one of eight opaque ids and `/v1/units` has no
  status endpoint to resolve them — §2.10.5 confirmed, with `unit.status_changed` as the only signal.
  Ownership is `OWN` 454 / `CUSTOMER` 20. Expirations is empty, so F7's expiration half ships
  untested against real data by necessity, and the plan should say so rather than imply coverage.

  **Verified by:** `pnpm typecheck` (api + shared), `lint:fleetpal-contract --self-test` and the gate
  itself (19 resources, 16 vocabularies), and the probe's own run against the live account.

  **Next is F5** (identity resolution), which needs no credential and now has a measured target to
  hit: 415/11/48, eight duplicate VINs, ten VIN-less units.

- **2026-09-21 · F5 DONE — the matcher, the resolver, and the screen's three verbs.**
  `modules/fleetpal/unitMatch.ts` is the pure decision (VIN → number → unmatched, the vendor's
  equipment category a tie-breaker and never a decision); `resolveUnits.ts` fetches, compares and
  writes; `maintenance/routes/fleetpalUnits.ts` is `GET /api/maintenance/fleetpal/units`,
  `POST …/units/resolve` and `POST …/units/:fleetpalId/link`, view roles on the read and manage on
  both writes. `fleetpalUnitLinkSchema` is in shared, beside the vendor contracts and marked as ours.

  **Two module edges are declared rather than taken.** `fleetpal -> roster` (the candidate set, read
  through `listEquipmentIdentities`) and `maintenance -> fleetpal` (the section a shop manager
  arrives through) are now in `check-feature-boundaries.mjs`'s `API_ALLOW` with their reasons. The
  first would have passed `lint:table-access` as a bare `.from("vehicles")` read — which is exactly
  why it is written down instead.

  **⚠ The roster is read with `activeOnly: false`, and that is a measurement not a preference.** A
  truck sold in June still owns the repairs it had in May. 36 of the 474 units match by VIN only
  once the 61 retired rows are in the candidate set, so the active-only version would have silently
  orphaned their history — the failure would have looked like a slightly smaller fleet.

  **Ambiguity resolves to `unmatched`, with a reason.** Four reasons, because "add the VIN in
  FleetPal", "you have two trucks with one number" and "this unit was sold" are three different jobs
  for three different people. Our roster has no duplicate VIN and no duplicate unit number across
  517 rows (measured 2026-09-21, including across the two tables), so the branch costs nothing today
  and is what stops an imported duplicate from re-pointing a truck's history tomorrow.

  **A manual link is never overwritten by a re-resolve, and an unchanged match is never re-written.**
  The first is the `stageUnit` failure in a second place — a nightly job quietly undoing a person's
  answer; the second keeps the audit trail free of a row per unit per run.

  **Mutation proofs, four, each restored by copying the bytes back:** dropping the manual guard
  failed *"never overwrites a manual link"*; dropping the no-op guard failed *"writes nothing when
  the resolution has not changed"*; flipping the roster read to `activeOnly: true` failed *"asks the
  roster for RETIRED equipment too"*; and letting ambiguity resolve by sort order failed both
  *"refuses to choose when nothing breaks the tie"* and *"refuses a VIN that picks out two of our
  rows"*.

  **Verified by:** all 41 `lint:*` gates by name (`lint:boundaries` caught both undeclared edges),
  `pnpm typecheck` (api + shared), 4,140 api tests green, `expectOrgScoped` on the resolver's reads.

  **Next is F6**, the repair record's schema and ingest — the first FleetPal migration since 0334,
  and the step everything after it stands on.

- **2026-09-21 · F6 DONE (migration 0349) — the repair record, staged.**
  Eight tables (`fleetpal_vendors`, `fleetpal_shops`, `fleetpal_work_orders`, `fleetpal_jobs`,
  `fleetpal_job_items`, `fleetpal_service_history`, `fleetpal_meters`, `fleetpal_pm_schedules`) plus
  `fleetpal_pm_intervals`, all `layer=raw`, all deny-all, all org-scoped. Nine `stage_fleetpal_*`
  functions, each set-based, idempotent on `(org_id, fleetpal_id)`, `security definer` with EXECUTE
  revoked from `public`/`anon`/`authenticated`. The ingest is `modules/fleetpal/ingest/`: one file
  per resource family, `runIngest` owning the walk-stage-advance loop, `sweepRepairRecord` the order.

  **⚠ There are deliberately NO foreign keys between these tables.** Every pair is unique on
  `(org_id, fleetpal_id)` so a composite FK would be possible and would carry the org for free. It
  is still wrong: the sweep pages each resource separately by `updated_after`, so a job whose parent
  work order did not change in this window arrives with no parent staged — and an FK would turn that
  ordinary case into a failed sweep. The matrix pins the tolerance so nobody "tidies" one in.

  **⚠ No `technician` column, though the server sends one.** Staging F4's undeclared field would
  mean adding a contract field the spec-derived manifest does not have, which `lint:fleetpal-contract`
  refuses — correctly. The finding lives in §2.10.2; the database does not carry a half-fact.

  **Two findings from writing the matrix, both of them the matrix doing its job:**
  - **The first `asClient` helper proved nothing.** `set local role` lasts for a TRANSACTION, and
    PGlite runs each statement in its own when there is none — so the "browser" queries ran as the
    table owner and the file cheerfully reported anon reading a carrier's repair history and calling
    the ingest. Wrapped in `begin`/`rollback` (0334's shape), all 30 of those assertions flipped. A
    matrix that cannot fail is worse than no matrix, and this one failed for the wrong reason first.
  - **`lint:table-access` wanted the migration's own waiver line.** A `.sql` file has no module
    directory, so the gate cannot read ownership out of it; the waiver is how the authoring PR names
    the collector that consented. 0334 had the same line for the same reason.

  **Measured decisions in the schema:** `odometer` is `bigint` because this fleet reaches 663,000,000
  metres (412,000 miles) and an `integer` would have failed years later on one truck; money is
  `numeric` throughout and the five-way split is stored as sent, never recomputed, because a total
  that disagrees with its parts is a fact about the vendor's data; `quantity` is `numeric(14,3)`
  because a LABOR line's quantity is HOURS.

  **Mutation proofs, four, each restored by copying the bytes back:** setting the watermark from the
  clock failed *"moves to the highest `updated` SEEN, not to the clock"*; writing the shop position
  as a watermark failed *"writes a WINDOW position, never a watermark"*; advancing past a failed
  stage failed *"does not move when the stage call failed"*; and advancing when the PM intervals
  failed to write failed *"leaves the watermark where it was when the intervals failed to stage"*.

  **Verified by:** all 41 `lint:*` gates by name (`lint:table-access` caught the missing waiver),
  `pnpm typecheck`, the new `supabase/tests/fleetpal-repair-record.test.mjs` (69 assertions,
  `RESULT: 69 passed`), `rls.test.mjs` (158 tables covered, 0 unseedable), 4,153 api tests green.

  **⚠ Nothing calls the ingest yet, and that is the deploy window being respected.** 0349's
  functions are served ~3 minutes before `migrate.yml` applies them; the scheduler that calls them is
  **F8**, a separate merge. A reader shipping in this PR would have spent that window asking
  PostgREST for a function the database did not have.

  **Next is F7** (defects, issues, expirations — the bounded-re-read tier), then **F8**, the
  scheduler that finally runs all of this on a cadence.

- **2026-09-21 · F7 DONE (migration 0350) — the bounded-re-read tier.**
  `fleetpal_defects`, `fleetpal_issues`, `fleetpal_expirations` plus three `stage_fleetpal_*`
  functions, and `ingest/condition.ts` — which is the file that has to keep saying, out loud, that
  **these three siblings sync three different ways because the vendor made them different.**

  Issues watermark (they carry `updated`). Defects are the open list in full PLUS everything
  `detected_after` the last window, merged by id, with **a day of overlap** because the two clocks
  are not the same clock. Expirations are `is_completed=false` in full.

  **Neither half of the defect strategy is enough alone, and the code says which failure each
  covers.** `is_resolved=false` on its own never returns a defect that was repaired between two
  sweeps, so our copy would show it open for ever; `detected_after` on its own misses one detected
  before the window and resolved inside it, because that filter is about DETECTION and not about
  change. The residual gap — detected long ago, resolved recently, already dropped off the open
  list — is stated in the header rather than papered over.

  **Two facts recorded in the schema because no surface may invent them.** `Defect.dvirs` is stored
  as the opaque `text[]` it is: there is no `/v1/dvirs` in the 71 paths, so it is evidence of how
  long a defect went unrepaired and never something to follow. `Expiration.target_status` names a
  unit-status id nothing exposes — F4 found 8 distinct opaque status ids on the live units and no
  resolver for any of them — so it is stored opaque and left unlabelled.

  **⚠ Expirations is EMPTY on the live account** (0 rows, F4). This path is proved against the
  vendor's documented shape and nothing real, so F11 must not present an empty list as "nothing
  expires". The ingest still advances its position when it finds none, so "we looked and there was
  nothing" stays distinguishable from "we never looked".

  **Mutation proofs, two, restored by copying the bytes back:** dropping the `detected_after` half
  failed *"pulls the open list AND everything detected since the last window"*; writing the defect
  position as a watermark failed *"writes a WINDOW position — a defect has no `updated` to watermark
  on"*.

  **Verified by:** all 41 `lint:*` gates, `pnpm typecheck`, the extended matrix
  (`RESULT: 93 passed, 0 failed` — the F7 tables ride F6's matrix rather than re-applying 350
  migrations to say the same things), 4,158 api tests green.

  **Next is F8**, the scheduler — the step that makes any of F6 or F7 actually run.

- **2026-09-21 · F8 DONE — the sweep runs on a cadence, and the register says who owns it.**
  `fleetpal_sync` joins the `JobKind` union with a handler registered in `queue/handlers/index.ts`
  and `KIND_CAPS.fleetpal_sync = 1`; `modules/fleetpal/scheduler.ts` dispatches per org through the
  jobs ledger; `startFleetpalScheduler` is in `startAllSchedulers`. `docs/WORKER-DEPLOYMENT.md`
  gains a table of the four vendor-calling schedulers, what bounds each, and why this one's bound is
  the weakest.

  **⚠ `FLEETPAL_SYNC_ENABLED` defaults to FALSE.** Every other flag in this integration could
  default on; this one cannot. `RUN_SCHEDULERS_IN_PROCESS` defaults to **true**, so a service nobody
  hands that variable to runs the whole scheduler set — which is exactly how `@fleetguard/web` came
  to run every poller beside `api` until 2026-09-05. Against a vendor that publishes no rate limit
  and sends no limiter headers (F4: 94 requests, zero `X-RateLimit-*`, zero 429s), a second polling
  process would double the request rate **invisibly**: the ledger refuses the overlapping dispatch,
  so the only symptom is a request count nobody watches. Opting in per environment makes the second
  copy a deliberate act.

  **One cadence, not two — the plan's own proposal, measured away.** F8 was written as "the repair
  record hourly, the catalogues daily". Every resource in the sweep is watermarked or bounded, so an
  hourly pass over a quiet collection asks `updated_after=<an hour ago>` and gets an empty page: the
  cost of "too often" is one round trip per resource and the cost of "not often enough" is a report
  built on yesterday's vendor list. One hourly sweep, `FLEETPAL_SYNC_HOURS` to change it, and a
  comment naming F12's parts catalogue as the thing that could make this worth revisiting.

  **The sweep order is units → repair record → resolve**, and the job fails only when EVERY resource
  failed. One bad page on `job-items` must not freeze the watermarks of the other seven behind a red
  job nobody can read.

  **`orgsWithFleetpal` requires the switch ON *and* a key stored.** An enabled row with no key is a
  401 per tick for ever; a sealed key with the switch off is the kill switch working, and a
  scheduler that ignored it would make the switch decorative.

  **Mutation proofs, two, restored by copying the bytes back:** deleting the handler registration
  failed *"has a registered handler — a kind with none queues for ever and looks healthy"* (the
  failure F8's done-when exists for), and dropping the `api_key_sealed is not null` filter failed
  *"needs the switch ON *and* a key stored — neither half alone"*.

  **Verified by:** all 41 `lint:*` gates (`lint:boundaries` caught the undeclared `fleetpal -> org`
  edge and it is now declared with its reason), `pnpm typecheck`, 4,165 api tests green.

  **⚠ Nothing sweeps in production until two things happen**, both owner acts: `FLEETPAL_SYNC_ENABLED=true`
  on `@fleetguard/api` only, and the key stored per org through `setApiKey` (which needs
  `SECRETS_ENCRYPTION_KEY`, already set there). Until then the collector is built, tested and idle.

  **Next is F9** — per-unit cost and the coverage ratio — **and it is BLOCKED on Q9**, the ruling
  about how the ratio joins FleetPal invoices to `mcleod_ap_vouchers` now that `Vendor.code` is
  known to be populated on 1 of 761. D-FP4 binds the ratio to the first cost figure, so F9 cannot
  ship half of itself while the question is open.

- **2026-09-21 · Q9 and Q4 RULED by the owner.** Q9 → **(a)**: the coverage ratio joins on the
  invoice number alone and is reported as a bound, in those words, on the page. `Vendor.code` is
  populated on 1 of 761 (F4), so there is no exact key into `mcleod_ap_vouchers`, and a normalised
  vendor-name match is the class of guess D-FS5 bans; a populated `code` later upgrades this to an
  exact figure with no code change beyond the join. Q4 → **(c) for receipts, (a) for consumption**,
  the plan's own recommendation. §6.2 is now empty and F9 and F13 are both unblocked.

- **2026-09-21 · F9a DONE (migration 0351) — the half of the coverage ratio nobody had staged.**
  `fleetpal_purchase_orders` and `fleetpal_po_invoices`, two `stage_fleetpal_*` functions, and
  `ingest/purchasing.ts`. Both are plain watermarked `runIngest` resources — `PurchaseOrder` and
  `POInvoice` each carry `updated` and each endpoint takes `updated_after`, which makes this the
  easy tier and the whole file 105 lines.

  **⚠ The finding this step exists for: F9 could not be built as written.** The plan said *no
  migration*, and §2.4's bridge runs `work_order → /v1/purchase-orders →
  /v1/purchase-order-invoices`. F6 staged the repair record, F7 the condition tier, F12 stages the
  parts catalogue, F13 reads receipt ITEMS straight through `recordMovement` without staging them —
  **and no step in F0–F15 ever staged purchase orders or their invoices.** The contracts had been in
  `packages/shared/src/fleetpal/purchasing.ts` since F1 and were corrected against the live account
  at F4, the client could walk both collections, and there was no table for the answer. Under D-FP4
  that is not a missing extra: the ratio is bound to the first cost figure, so the gap made the cost
  figure unprintable and F9 unbuildable. The only alternative was to compute the ratio per request
  by walking 3,969 + 4,010 rows through an API measured at p95 2.29s per page with no published
  rate limit — the collector run from a web request.

  **Two merges, because the scheduler already exists.** F6 shipped its ingest with no caller and F8
  shipped the caller, and at the time that was a precaution. It is not any more: `fleetpal_sync`
  runs hourly, so a sweep tick inside the ~2m44s between Railway serving this merge and
  `migrate.yml` applying 0351 would ask PostgREST for two functions the database does not have.
  `purchaseOrdersIngest` and `poInvoicesIngest` are exported and tested and nothing calls them; the
  line that adds them to `sweepRepairRecord` is F9b's first commit.

  **⚠ Both vendor columns are stored, and the coalesce lives at READ.** `payable_to` is null on
  81.5% of the live account (F4) because the vendor sets it only when the payee DIFFERS from the
  supplying location. Collapsing the pair on the way in would store an interpretation and destroy
  its input — "the payee is the supplier" and "the payee was never recorded" would become one row,
  unrecoverably. The matrix pins both halves, including which one the coalesce used.

  **⚠ `invoice_number` carries NO unique constraint, on purpose.** It is not unique across vendors —
  the vendor's own documentation says so — and a collision is the fact D-FP15's bound is made OF: it
  is counted at read and excluded from the headline, never rejected at write. A unique index there
  turns the honest answer into a failed sweep, which is what the mutation proved (the whole matrix
  died at `nbtinsert.c:673` before it could reach its RESULT line, i.e. as "did not execute").

  **D-FP15 and D-FP16 are new**, and D-FP15 is the part of Q9(a) the ruling did not have to settle.
  Joining on a number alone has error in BOTH directions — a differently-formatted number is a
  missed match and a colliding number is a false one — so "at least X%" is not automatically true.
  It becomes true by counting only a FleetPal invoice number that matches **exactly one**
  maintenance-family voucher in the month: the numerator is then a subset sum of the denominator's
  own family, the ratio cannot exceed 100%, and everything excluded could only raise it. D-FP16 is
  why that survives: the number is stored exactly as entered, no trim, no case fold, no
  zero-stripping, anywhere between the wire and the join.

  **Mutation proofs, nine, each restored by copying the bytes back.** Seven on the mapping:
  coalescing the vendor pair at ingest failed *"keeps `payable_to` and `vendor_location` APART, null
  and all"*; dropping the work-order id failed *"keeps the work-order id — without it a dollar
  cannot reach a truck"*; `?? 0` on a null total failed *"carries a null `total_payments` as null,
  never as zero"*; negating a CREDIT failed *"keeps a CREDIT's type beside its POSITIVE amount, and
  derives no sign"*; reading `created` instead of `date` failed *"keeps the invoice date, which is
  the month the ratio is grouped by"*; dropping the purchase-order id failed *"keeps the
  purchase-order id"*. Two on the migration: the unique index above, and coalescing the vendor pair
  inside the stage function failed *"both vendor columns survive staging"*.

  **⚠ One mutation SURVIVED, and fixing the test is the finding.**
  `.trim().toUpperCase().replace(/^0+/, "")` on the invoice number left all ten tests green. F4's
  three real numbers — `WI012764`, `4010489436`, `12845` — are already uppercase, already trimmed
  and have no leading zero, so a normaliser and the identity are indistinguishable against the
  recorded page. The assertion that D-FP16 rests on was proving nothing. The discriminating case is
  now synthetic and says why in place: `" 0012845\t"` is the shape the assertion is ABOUT rather
  than one the account has happened to produce, and a supplier who pads to eight digits plus one
  data-entry space are both ordinary.

  **A second matrix finding, about the matrix rather than the schema.** The unique-index mutation
  first killed the process at the CREDIT assertion, which was reading `undefined` because its row
  rode the rolled-back batch above it. A staging call is atomic, so one refused page takes every
  later assertion's data with it and they die instead of reporting — and a matrix that cannot reach
  its RESULT line is read by `run-tests.mjs` as "did not execute", not as red. The credit is now
  staged in its own call and the reads are guarded.

  **Verified by:** all 41 `lint:*` gates by name, `pnpm typecheck`, the extended matrix
  (`RESULT: 111 passed, 0 failed`, up from 93), the new
  `modules/fleetpal/ingest/purchasing.test.ts` (10 tests), and the full api suite.

  **Next is F9b** — wire the two ingests into `sweepRepairRecord`, then the cost endpoint and the
  coverage endpoint in ONE PR, because D-FP4 does not allow the first without the second.

- **2026-09-21 · F9b DONE — the first per-truck repair cost, and the bound that lets it be printed.**
  `GET /api/maintenance/fleetpal/coverage` and `GET /api/maintenance/units/:kind/:id/maintenance`,
  both in `maintenance/routes/fleetpalCost.ts`; the arithmetic is pure in
  `packages/shared/src/fleetpal/coverage.ts`; the reads are `modules/fleetpal/coverage.ts` and
  `modules/fleetpal/unitCost.ts`. F9a's two ingests are now in `sweepRepairRecord`.

  **THE BOUND, HAND-COMPUTED ON REAL DATA — July 2026**, the done-when this step exists for. The
  FleetPal side walked live from `/v1/purchase-order-invoices`, the McLeod side read from production
  with `supabase db query --linked`, and the two put through the same `computeCoverage` the endpoint
  calls:

  | | |
  |---|---:|
  | FleetPal invoiced (217 invoices) | **$215,782.05** |
  | GL maintenance family (15 signed accounts) | **$219,301.48** |
  | Confirmed in the AP ledger | **$127,601.11** |
  | **The bound** | **at least 58.2%** |
  | matched exactly one voucher | 57 |
  | matched several (collisions, excluded) | **0** |
  | matched nothing (excluded) | 160 |
  | matched but the amounts disagreed | 4 of 57 |

  **Read the 98% and the 58% together, because that gap IS the answer.** FleetPal's raw invoicing is
  98.4% of the ledger's maintenance family, which looks like near-total coverage and is exactly the
  plausible-but-wrong figure D-FIN10 refuses — it is a ratio of two unjoined totals and would read
  as 98% coverage whether or not a single invoice were the same invoice. Only 58.2% can be shown to
  be the same money. The other 40 points are not missing maintenance; they are maintenance we cannot
  *prove*, and the ruling's own words — "at least" — are what makes the page honest about which.

  **⚠ 160 of 217 numbers matched nothing, and the vendor's own data says why.** July's invoice
  numbers include `"137286201 and 137290236"`, `"CHK955 and 400167"`, `"RECEIPT: 9086"`,
  `"30472000053 Paid already"`, `"tlz50008508 - receipt of BOrder"` and
  `"Paid by company CCard - JOEL"`. That last one will never match a voucher because it never was
  one. This is a free-text field a human types, which is the strongest possible argument for D-FP16
  — any normaliser we wrote would make some of these match something, and nobody could afterwards
  tell which figures were evidence and which were our own tidying. **0 collisions** across 183
  distinct numbers also retires the worst fear in Q9: the ambiguity the ruling accepted did not
  occur once in a real month.

  **⚠ August 2026 cannot be answered AT ALL, and that is the D-FP4 refusal firing on production.**
  `mcleod_gl_totals` has no swept row for August — the last swept month is July — so the endpoint
  returns **409 `coverage_unavailable`** for any window touching it rather than a cost figure with
  no denominator. This is the owner's outstanding McLeod sweep showing up as a refusal instead of as
  a wrong number, which is the entire point of the rule.

  **⚠ `mcleod_ap_vouchers` cannot be filtered to maintenance, and D-FP17 records why.** The obvious
  numerator — "maintenance-family vouchers FleetPal matched" — does not exist: `ap_glid` is the
  accounts-payable CONTROL account, `20000000` on 1,278 of 1,658 rows and null on the rest, one
  distinct non-null value in the whole table. The expense distribution is on voucher detail rows
  nothing stages. FleetPal supplies the classification instead, because every invoice it holds is
  against a maintenance purchase order. Had this not been measured, the reader would have been
  written, the gate would have passed, and the bound would have been computed against a denominator
  of every voucher in the company.

  **The refusal is a 409, not a 200 with a null.** A caller that forgets to check a null prints the
  cost anyway; a caller that ignores a 409 prints nothing. And the bound is computed BEFORE the cost
  in the handler, so there is no code path that produces a cost figure without one.

  **⚠ Per-unit cost SUMS across every `fleetpal_units` row for a vehicle.** Eight VINs appear twice
  at the vendor (F4), so the read is an `.in()` over every mapped id and the test asserts the QUERY
  rather than its result — a recorder that does not filter cannot fail an `.eq()` on the first id.

  **Mutation proofs, twelve, each restored by copying the bytes back.** Four on the pure bound
  (counting a collision, counting an unmatched number, a null denominator becoming a zero ratio, a
  CREDIT adding), four on the reads (taking the first mapped unit, `?? 0` on a null total, a trailer
  taking vehicle mileage, the denominator not filtering to the signed family), one on the route
  (deleting the `coverageIsPrintable` gate, which failed all three D-FP4 tests), and three more
  below.

  **⚠ Two mutations SURVIVED and both fixes are the finding, not the mutation.**
  - **The one-day downtime floor.** `Math.max(1, …)` could be deleted with every test green: the
    fixture ran 17:00→21:30 and `Math.ceil(4.5h / 24h)` is already 1. The floor is only load-bearing
    when the two stamps are EQUAL, which is what a shop stamping both at close actually sends, so
    that case is now explicit and says why.
  - **The null denominator.** `?? null → ?? 0` left all seventeen tests green, because the pure
    layer maps a ZERO denominator to a null ratio too — so the 409 fired either way and no assertion
    could see the difference. What the difference reaches is the page: a null prints a dash and a
    zero prints "$0.00", i.e. "the company spent nothing on maintenance in August". It did not; we
    have not swept it. The coverage endpoint now asserts the null directly.

  **And one assertion was simply wrong about arithmetic.** 663,000,000 metres is **411,969** miles,
  not the 412,000 this plan and 0349's header both round it to. Asserting the round number failed,
  which is the test doing its job; a conversion is pinned to what the divisor produces and never to
  a figure quoted in prose.

  **Two module edges declared rather than taken:** `fleetpal -> mcleod` (the denominator and the AP
  vouchers, through McLeod's exported readers — `readVoucherNumbersWindow` is new, because
  `readApVouchersWindow` does not select `invoice_number` and widening it would change a shape every
  financial caller depends on) and `fleetpal -> samsara` (`readVehicleMonthlyMiles` for cost per
  mile, a MAINTENANCE metric that does not enter the fleet report, D-FP3).

  **Verified by:** all 40 `lint:*` gates by name with `$?` checked, `pnpm typecheck`, 4,193 api
  tests, 3,054 shared tests, and the July hand-computation above.

  **⚠ What is NOT proved end to end, and why.** The endpoint reads `fleetpal_po_invoices`, which is
  empty in production because nothing sweeps yet — `FLEETPAL_SYNC_ENABLED=true` on `@fleetguard/api`
  and a key stored per org are both owner acts. So the table reads are proved by the route tests and
  the arithmetic by the July figures above, and the two meet for the first time on the day the sweep
  is switched on. The first real run should reproduce **58.2% for July 2026**; a materially different
  number means the staging lost something the live walk had, and that is the check to make.

  **Next is F9c** — VMRS descriptions resolved live (D-FP8) — which F9's prose asked for and F9's
  done-when did not, and which lands before F10 because "013" is not an answer a shop manager can
  use. **Then F9d**, the roll-up (added 2026-09-21, see the entry below).

- **2026-09-21 · The labour seam, the equipment split, and the roll-up nobody had scoped.**
  No code. Three measurements against the live account and production, two new decisions
  (**D-FP18**, **D-FP19**), a correction to §2.3, a new step **F9d** and a new question **Q10**.

  **§2.3 was backwards, and that is the headline.** It predicted FleetPal would cover "an unknown
  fraction of $1.38M" — a subset of the ledger. Measured for July 2026, FleetPal's per-unit repair
  total is **$314,030.49** against a GL maintenance family of **$219,301.48**: a **superset, by
  43%**. Every reconciliation built on the old assumption would have reported ~$95k of phantom
  ledger spend, every month, and the arithmetic would have looked fine.

  **The five-way split names the cause in one line.** parts $153,246.53 · **labour $100,883.60 over
  982.6 hours** · services $55,456.55 · fees and tax $4,443.81. The gap is $94,729 and the labour
  line is $100,884. Strip labour: FleetPal reads **$213,146.89**, within **2.8%** of the GL family
  and within **1.2%** of FleetPal's own PO invoices ($215,782.05) — two independent corroborations
  that arrive from different tables. Shop hours are payroll in McLeod, filed under wages, never
  under the maintenance family.

  ⚠ **Which of those 982.6 hours are in-house versus billed on a vendor work order is NOT measured.**
  The mechanism is strongly indicated and not established. What is certain is the arithmetic
  consequence, and D-FP18 is written on the consequence rather than on the explanation: per-unit
  cost has two values — **operational** (labour in, the headline a fleet manager wants) and
  **external** (labour out, the only one comparable to the ledger) — and no surface may switch
  between them quietly.

  **⚠ 81.5% of the ledger's maintenance cannot be attributed to an equipment type at all.** McLeod
  names the type on 4 of the family's 15 accounts: Trailer Repair and OTR Trailer Tires
  ($36,781.52), OTR Truck Tires and Truck Wash ($3,808.35). The other **$178,711.61** is blind, and
  the single largest account in the family — Tires, $71,290.62 — covers both. FleetPal attributes
  **100%**: all 1,047 July jobs resolved to a tractor or a trailer with **none left over**, which
  also re-proves F5's matcher against a month of real work rather than a fixture.

  | July 2026 | total | labour | ex-labour | jobs | units |
  |---|---:|---:|---:|---:|---:|
  | Tractors | $204,856.88 | $61,019.26 | $143,837.62 | 615 | 116 |
  | Trailers | $109,173.61 | $39,864.34 | $69,309.28 | 432 | 92 |

  **Trailers are a third of the repair bill and the ledger can see a fifth of that.** They are also
  more labour-heavy — 36.5% of their cost against 29.8% for tractors — so **the D-FP18 seam is not a
  constant and cannot be corrected with one fleet-wide percentage**. That is D-FP19, and it is the
  sharpest statement yet of why this collector exists: the split the shop manages by is one FleetPal
  knows exactly and the ledger mostly cannot.

  **F9d is new, and the gap it fills is the same shape as F9a's.** F9b answers one truck, one
  window, one total. "Weekly, monthly and yearly per truck" and "trucks versus trailers" are both a
  loop over that endpoint today, and twelve calls each recomputing a monthly bound is not a report.
  Nothing in F0–F15 covered it. Two constraints are written into the step rather than discovered in
  it: **the coverage bound stays MONTHLY** — a weekly bucket inherits its month's bound and says so
  (**Q10**) — and **a yearly bucket is gated by the LEDGER, not by FleetPal**, which holds 21 months
  from 2025-01-01 against the ledger's 8 (2025-12 → 2026-07).

  **Measured, not assumed, in three places:** the account names and July amounts came from
  `mcleod_gl_accounts` joined to `mcleod_gl_totals`; the FleetPal totals from a live walk of
  `/v1/service-history`; the equipment split from matching a live walk of `/v1/units` against
  production's 272 vehicles and 245 trailers by VIN then number, the same order the shipped matcher
  uses. 205 tractor / 221 trailer / 48 unmatched, which reproduces F4's census exactly.

  **Next is F9c** (VMRS descriptions), then **F9d**, then F10. F9d wants Q10 ruled first, and it is
  the only open question in §6.2.

- **2026-10-04 · The connection door — the go-live step had no door to go through.** Production
  held **zero rows in every `fleetpal_*` table**, thirteen days after F8 merged. The "two owner acts"
  were `FLEETPAL_SYNC_ENABLED=true` and "the key stored per org through `setApiKey`" — and nothing
  called `setApiKey`. The key is sealed under the production `SECRETS_ENCRYPTION_KEY`, which exists
  only inside the api service, so the only other way to store one was copying that key onto a laptop,
  the posture `credentials.ts` is written against. A missing capability, not an owner delay.

  Built: `/api/integrations/fleetpal/{config,key,enable,disable,sync-now}`
  (`modules/fleetpal/routes/integration.ts`) behind a new admin-only capability
  `fleetpal.connection`, and the page `/settings/fleetpal` (surface `admin.settings.fleetpal`).
  **The key is probed against `/v1/shops/` BEFORE it is sealed** — a refused key is never written
  (400 `fleetpal_key_refused`), and neither is one FleetPal did not answer about (502). Storing a key
  and switching the sweep on take a fresh sign-in; switching it off does not. The status read names
  all three switches — the org's key, the org's sweep, the deploy's flag — because all three were off
  and no screen said so.

  **And the deploy flag was a trap.** `FLEETPAL_SYNC_ENABLED` was `z.coerce.boolean()`, and
  `Boolean("false")` is true: setting the kill switch to "false" would have switched the collector
  ON. Now the `PSP_ORDERS_ENABLED` enum shape. Pinned by "reads "false" as off — coercion read it
  as on".

  **Go-live, as it now is:** owner sets `FLEETPAL_SYNC_ENABLED=true` on `@fleetguard/api` only, then
  Settings → FleetPal integration → paste key → Switch sweep on → Sync now. The first sweep should
  reproduce **"at least 58.2%" for July 2026** (§8, F9b).
- **2026-10-04 · F9c DONE — and the thing it resolves was never a code.** Every `component` field
  FleetPal sends (Job, JobItem, ServiceHistory, Defect, Issue, PMSchedule) is the opaque id of a
  `/v1/vmrs-components` node — the spec says "a `/v1/vmrs-components` id" on each, and the fixtures
  carry `hovDtcRc`, `SVQX9Nc4`. F9b's `UnitRepair.component` was documented as a CODE and the step
  text above said "a repair report that cannot say ALTERNATOR must still say 013". We never hold the
  013. So F9c resolves **id → code + words**, and its degraded answer is `componentLabel: null`, with
  the page falling back to the shop's own free-text `description` of the repair — printing the id
  would be worse than printing nothing.

  `modules/fleetpal/vmrs.ts`: one `GET /v1/vmrs-components/{id}/` per distinct id not already held,
  six at a time, 5 s deadline, no retry; an in-process cache keyed **org + id** (a 404 is "another
  company's", and companies add their own codes), one hour, 5,000 entries. A 404 is cached as null;
  an outage is not, so the next page view asks again. The module imports nothing that can write —
  pinned by "holds no database client — the words have nowhere to be written".
  `componentLabels.ts` unseals the key on the read path, which is the cost this step was split out
  to name, and answers every label null for an org with no key or with its sweep off.
  The `CodeKey33` schema (the vendor generator's name, kept verbatim) joined the field manifest, so
  `lint:fleetpal-contract` holds `fleetpalVmrsComponentSchema` like the other twenty.

  **Next: F9d**, which wants **Q10** ruled, then F10.

- **2026-10-04 · The first production sweep, and the defect it found.** The owner set
  `FLEETPAL_SYNC_ENABLED=true` and pasted the key. The first sweep started 14:23Z. Two runs were
  released by deploys (merges restart the api) and resumed from their watermarks, as designed.
  Staged by 15:17Z, as rows seen:
  - vendors 764
  - work orders 5,400
  - jobs 13,090
  - shops 1
  - service history 13,047
  - purchase orders 4,056

  **Job items failed: "canceling statement due to statement timeout", 0 staged.** `runIngest`
  sent a whole walk in ONE `stage_*` call. 13,090 jobs fit; 35,121 job items did not. Because the
  watermark only moves after success, every hourly sweep would have repeated the same full walk and
  the same timeout, for ever. Meters (135,631 at F4) were next in line.

  Fixed: `STAGE_BATCH = 1,000` rows per call, stopping at the first refusal, with the watermark
  moved only after every batch succeeds. A re-run rewrites the written batches identically. Pinned
  by two tests, both caught when the loop is collapsed back to one call. The other staging calls
  (shops 1, defects 604, expirations 0, PM schedules) are small; the PM schedule count is read from
  this sweep's result before that claim stands.

- **2026-10-04 · Defects and expirations never staged: FleetPal 500s on a lowercase boolean.**
  Production's `fleetpal_sync_state` at 16:29Z, migration 0423: `defects` and `expirations` both
  read `last_error = "server: FleetPal returned 500"` (15:37Z), `rows_seen` 0, and both tables
  hold **0 rows**. **The entry above calling defects "small" (604) was wrong:** 604 is F4's count,
  and nothing has ever staged one. PM schedules did stage: **1,037** rows seen, no error. Issues
  298, purchase-order invoices 4,095.

  Measured against the live account with read-only `GET`s, same key:

  | Query | Answer |
  |---|---|
  | `/v1/defects/?is_resolved=false` / `=true` | **500**, HTML |
  | `/v1/defects/?is_resolved=False` / `=0` | 200, **46** |
  | `/v1/defects/?is_resolved=True` / `=1` | 200, **578** |
  | `/v1/defects/` (no filter) | 200, **624** = 46 + 578 |
  | `/v1/expirations/?is_completed=false` / `=true` | **500**, HTML |
  | `/v1/expirations/?is_completed=False` / `=0` | 200, 0 |

  The spec types both parameters as an array of boolean and says nothing about spelling. The
  collector sent `"false"` at both call sites (`ingest/condition.ts`). `FleetpalClient.walk` run
  against the live account reproduces the production error with `false` and walks 46 defects with
  `False`. Fixed: both send `FLEETPAL_FALSE = "False"`. The two F7 tests that assert the URL now
  expect `False`, and both fail when the constant is put back to `"false"`. `/v1/issues/` takes no
  `is_resolved` parameter (absent from its spec entry; it answers 298 with or without it), and no
  other boolean query value is sent anywhere in `modules/fleetpal`.

  Like #1278, this reaches production with the next release, not on merge. The post-release check
  is the handoff's: every resource has rows and no `last_error`. That includes defects (46 open,
  plus whatever was detected in the overlap window) and expirations (0 rows, no error).

- **2026-10-15 — the sweep never walked `/v1/units/`; it does now, first.** Found while auditing
  the roadside-inspection plan (a maintenance violation is to be tied to its FleetPal repair).
  Production that morning: 5,512 work orders, their jobs, items, purchase orders and invoices all
  syncing hourly with no `last_error` — and `fleetpal_units` **empty**, with no `units` row in
  `fleetpal_sync_state`. `stageUnit` (F2) had no caller since it was written; the handler's comment
  said "units first" and neither it nor `sweepRepairRecord` walked them. So `resolveStagedUnits` had
  nothing to resolve, and per-unit cost, the shop backlog and every unit join read no truck. No
  resource reported a failure because the missing one had no position to fail against.

  `ingestUnits` (`ingest/equipment.ts`) now runs first in `sweepRepairRecord`: watermarked on
  `updated` (`updated_after`, exclusive), walked without `is_archived` — measured the same day, the
  bare list answers **489** units of which **81** are archived — and staged one row at a time through
  `stageUnit`, which leaves `vehicle_id`/`trailer_id`/`match_method`/`matched_at` alone. No migration.
  Tests in `ingest/units.test.ts`; removing the sweep's call fails "walks units FIRST", and staging
  past a refused row fails "stops at a refused unit".

  Reaches production with the next release. The check after it: `fleetpal_units` ≈ 489 rows, a
  `units` row in `fleetpal_sync_state` with no `last_error`, and the unmatched count on the
  FleetPal units page — F4 measured 48 unmatched of 474.

- **2026-10-27 · F12 pulled forward by the owner (MAINTENANCE-SECTION-REDESIGN-PROPOSAL.md Q-MX2).**
  Asked whether Parts should hide until FleetPal fills it, the owner answered: *"We have full
  FleetPal access via API, why are we not populating parts in there?"* Parts stays a sidebar row and
  F12 (the parts catalogue sync) is next after the shop worklist (M2), ahead of F10/F11, which the
  redesign's M3 then builds. The DE plan's §0 ruling stands: shop parts come from FleetPal, truck
  equipment is ours.
- **2026-10-28 · F12a — migration 0525 (`claude/fleetpal-f12a-parts-identity`).** `parts.fleetpal_id`
  (unique per org where set, partial index), `parts.fleetpal_unit` (the vendor's word, kept), and
  `'unmapped'` admitted by the unit-of-measure CHECK. The quantities-and-locations question F12's
  note left open is CLOSED by the contract itself: `fleetpalPartSchema` has no quantity and no
  location (D-FP11, F4), so FleetPal supplies the catalogue and the count supplies the balance;
  D-INV10 stands as written. Readers and the sync ship in the next merge (F12b), after
  `migrate-staging` applies this. Pinned in `supabase/tests/inventory-stock.test.mjs` rule 12 — six
  assertions, two of them proved by mutating the migration (no `'unmapped'` → one fails; a plain
  index → the duplicate-id assertion fails).
- **2026-10-28 · F12b — the catalogue sync (`claude/fleetpal-f12b-parts-sync`).** Measured first,
  read-only walk of `/v1/parts/`: **7,590** parts; `unit_of_measure` null 6,531 · `ea` 922 · `bx`
  68 · `set` 20 · `pk` 17 · `gal` 15 · `ft` 6 · `lb` 5 · `pr` 3 · `oz` 1 · `pt` 1 · `disp` 1 (twelve
  values, not the spec's 23); `type` VENDOR_HIDDEN 4,032 · INTERNAL 3,522 · VENDOR 36; **4,031
  entries have no number** (the VENDOR_HIDDEN quote lines); 7 numbers appear twice (case-
  insensitive); `serialized_part` 0; UPC set on 3; `manufacturer` (an id) on 865; `component` on
  all; longest description 322, 15 blank. Decisions, recorded here as **D-FP18–D-FP21**:
  **D-FP18** parts are written through maintenance's `syncFleetpalPart`, not a `fleetpal_parts`
  mirror (boundary edge `fleetpal -> maintenance` declared); found by `fleetpal_id` → updated in
  place (number, description, unit, barcode; never manufacturer, category, notes, photo, active);
  found by number on a hand-typed part → ADOPTED; found by number on another FleetPal id → reported
  as a duplicate, never merged. **D-FP19** `FLEETPAL_UNIT_MAP` maps the seven exact counterparts
  (`ea bx set gal ft lb pr`); `pk pt oz disp` and anything else are `unmapped`; a NULL unit is
  `each` with `fleetpal_unit` null — null is not unmapped. **D-FP20** entries with no number are
  skipped, not invented a number for; a blank description becomes the number; a long one is cut to
  240. **D-FP21** the sweep runs in the hourly tier after vendors, watermarked on `updated`, moving
  only past timestamps every row of which was written. Web: `PartForm` offers "Not mapped" only on
  a part that already carries it; the part's page says *Not mapped — FleetPal says "disp"* and
  *Comes from: FleetPal*; the edit drawer says what the next sweep overwrites. First production
  sweep should report ≈3,558 created (3,522 INTERNAL + 36 VENDOR, minus 7 duplicates and any
  hand-typed adoptions).
- **2026-10-28 · F10 + F11 — the truck's page (`claude/maintenance-m3-hub`, MAINTENANCE-SECTION-
  REDESIGN-PROPOSAL.md M3).** F10 is built on `/shop/units/:kind/:id`: Needs attention · In the shop /
  repair history · Due · Annual inspection · Equipment it carries · Roadside inspections · Papers, no
  tabs, the two verbs in the header and the phone's bottom bar. Two reads: `GET /units/attention`
  (`maintenance/unitAttention.ts`, every unit on the worklist and why, one derivation for the list and
  the page) and `GET /units/:kind/:id/shop-file` (roster's `getUnitShopFacts` + the collector's
  `readUnitShopRecord`, `.in()` over every FleetPal unit the row resolves to). The record is the
  work orders (D-INV10); the money is one line through F9b's gated endpoint, printed only with its
  "at least N%" bound or with the refusal (D-FP4/D-FP15). `ShopWorkOrderDto`/`ShopDefectDto` carry
  `vehicleId`/`trailerId` from the F5 mapping, and the fleet pages' `UnitWorkOrdersCard` reads the
  unit's own file by id — matching an order to a truck by the number string was a second rule beside
  the mapping. F11: `pmStatus` in shared is the ONE judgement (the board's `pmWarning` now calls it);
  `fleetpal/pmDue.ts` judges every non-annual schedule under FleetPal's own name ("PM Reefer" 44,
  "Replace Suction Manifold" 31 in production) and `projectPmDue` writes `vehicles.next_pm_due_*`
  after every sweep through roster's new `recordVehiclePmDue` (write-on-change; a truck whose
  schedule FleetPal deleted is cleared to null, not left holding a date). **D-FP22** — the meter is
  the roster's (Samsara's): measured 2026-10-28, FleetPal's latest ODOMETER reading and
  `current_odometer` differ by a median of 109 mi across 227 matched trucks (171 of FleetPal's under
  a week old), and two readings of one fact would put "due" on one screen and "ok" on another; the
  page prints FleetPal's reading beside it as a fact. Done-whens held: a truck 500 mi from due is
  projected at that due point across both of its FleetPal units (`projectPmDue.test.ts`); a truck
  with no schedule shows nothing and a schedule nobody can judge says "Can't tell", never "OK"
  (`UnitDetailPage.test.ts`); the page is driven under `preview:local` with raw-JSON route mocks at
  390 and 834 px with zero console errors (`docs/plans/maintenance/screenshots/m3-*.png`). Open:
  nothing reads `vehicles.next_pm_due_*` yet — the Vehicles list is the obvious first reader, in its
  own PR.
- **2026-11-16 · F13a — migration 0621 (`claude/fleetpal-f13-receipts`).** The owner asked to build
  the plan's remaining steps (F13, F9d, F14, F15). Measured production first, and it changed F13's
  shape: **one** active stock location, **zero** movements ever recorded, **zero** non-zero shelf
  lines, 3,624 FleetPal parts in the catalogue; 661 part lines in the last 30 days (117 distinct
  parts, 637 of them in the catalogue), 592 of 16,240 part lines fractional; 223 purchase-order part
  lines in 30 days, all in the catalogue; `vendor_location` matches **0 of 4,416** POs to a staged
  vendor. As written, F13 could not work against `record_part_movement`: IV014 refuses anything over
  24 h old, and IV010 refuses every consumption on a shelf nobody has counted. Hence **D-FP23–D-FP26**.
  The start instant first went on `fleetpal_credentials`; `lint:table-writers` refused a maintenance
  function reading the collector's table, and moving it to `stock_locations.fleetpal_from` (one per
  org) also answered which location FleetPal moves — Q4's "default location" names a column that never
  existed. 0621 adds `part_movements.source`, `stock_locations.fleetpal_from` and IV030, and restates the ledger function with the FleetPal
  clock branch. Pinned in `supabase/tests/inventory-stock.test.mjs` rule 13 — thirteen assertions;
  four mutations of the migration (no `fleetpal_from` bound, no person's 24 h rule, `source` not
  written, unknown source accepted) each turn at least one red. The sweep that writes through it
  ships in the next merge (F13b), after `migrate-staging` applies this. **Q10** taken as (a).
- **2026-11-16 · F13b — the shelf sweep (`claude/fleetpal-f13b-shelf-sync`), on 0621.**
  `fleetpal/ingest/shelf.ts` runs in the hourly sweep after the purchase-order lines it reads.
  Every `RECEIVE` receipt line becomes a `received` movement, and every staged `PART` job line an
  `issued` one carrying the work order's reference and the resolved truck or trailer. Both go to the
  one place following FleetPal, re-offered for 7 days. Ids are `derivedUuid` of org + FleetPal line
  id. Maintenance owns the three doors (`getFleetpalShelf`, `partIdsByFleetpalId`,
  `recordFleetpalMovement`) and the switch: `POST /api/maintenance/inventory/locations/:id/fleetpal
  {follows}`, admin-only under `fleetpal.connection`, server-stamped, audited
  `maintenance.stock_location_fleetpal_started|stopped`. The web shows "Follows FleetPal since …" and
  the switch in Places' row menu, and "FleetPal" in a part's history "By" column.
  **⚠ All of it is behind `SHELF_COUNTING_SHOWN = false`** (Q-MX8 (a), 2026-10-28: shelf counting
  hidden until the shop asks), so it ships DORMANT. No place can be switched on from the product,
  and the sweep logs "No shop place follows FleetPal". The day the owner reopens Q-MX8, the order is:
  count the shelf, switch the place on, and FleetPal keeps it moving.
  Done-whens held: two runs over the same lines are one receipt and one issue (`shelf.test.ts`, "two
  sweeps over the same lines…", made to fail by a run-dependent id on either kind); a `CANCEL` line
  produces none, even when FleetPal ignores the type filter; D-INV11 is restated in
  `maintenance/inventory/fleetpalShelf.ts`'s header. Mutations of `shelf.ts` (no type re-check,
  usage before receipts, no lookback bound, both units named) each fail a test.
- **2026-11-16 · F9d — the roll-up (`claude/fleetpal-f9d-rollup`), no migration.** `GET
  /api/maintenance/fleetpal/rollup?from&to&bucket=week|month|year&kind=tractor|trailer|all&limit&offset`.
  - **Pure bucketing** is in `packages/shared/src/fleetpalRollup.ts`. Weeks start on Monday. Every
    bucket and unit row carries both D-FP18 values, and `byKind` (tractor, trailer, unmatched) is
    always present. FleetPal units fold per vehicle or trailer. An unpriced repair is counted, never
    summed as zero. A week straddling a month end carries both months' bounds (Q10 (a)).
  - **The reads** are in `fleetpal/rollup.ts`. Coverage is read first and gates everything; a refusal
    NAMES the unswept months.
  - **No roll-up table, measured:** twelve months is 9,290 service-history rows, read in 328 ms on
    `idx_fleetpal_service_history_org_completed` (EXPLAIN ANALYZE, production).
  - **July 2026 re-measured today does not reproduce §2.3, and the difference is the data, not the
    code.** Carrier-zone July: 1,079 repairs, operational $309,157.15, external $204,601.20, which is
    **6.7% below** the family's $219,301.48. §2.3 had 2.8% on 1,047 repairs on 2026-09-21, and
    FleetPal's history has gained rows since. The split: tractors 645 / $205,629.68 / external
    $141,215.58; trailers 434 / $103,527.47 / external $63,385.62 (§2.3a had 615 / $204,856.88 and
    432 / $109,173.61).
  - ⚠ UTC bucketing gives $219,860.58 external, within 0.3% of the family. That is worth knowing but
    is not a reason to bucket in UTC. `completed` is a real instant (busiest at 22:00 UTC, which is
    17:00 CT), and UTC pulls June 30's evening month-end closings into July, the same shift measured on
    work orders on 2026-10-07. Whether the ledger dates those June-30 bills in June or July is a
    question for the McLeod GL close, not for this step.
  - **No web page in this step.** Where the roll-up is drawn (a Shop tab beside Repair bills, or the
    fleet report) is the owner's call.
- **2026-11-16 · F14 — NOT built: FleetPal already takes Samsara's odometer itself.** Measured
  before writing into a vendor system for the first time. `fleetpal_meters` holds **76,168 `ODOMETER`
  readings with `source = SAMSARA`** since 2024-07-15, across 298 units, at a median gap of **1.0
  day** per unit. In the last 7 days FleetPal's own Samsara feed reached **191 of 228** active
  mapped tractors. Of the 37 it missed, only **3** have a recent `obd` reading on our side (787, last
  FleetPal reading 2026-10-16; 681, 2026-01-15; 644, both stale since 11-09). The rest are retired, in
  the shop, or silent in Samsara too, so a push would reach no further. Our latest `obd` reading
  leads FleetPal's by a median of 117 mi and half a day (225 trucks), which is the daily cadence and
  not a gap. A second feed into the same meter would race FleetPal's own on its out-of-order rule for
  three trucks' worth of value.
  **Recommendation:** fix those three units in FleetPal's Samsara connection (likely a
  device-swap mapping; see the `- OLD` suffix trap) rather than build a pusher. §2.11's premise —
  "PM schedules fire on whatever the shop last typed" — was true of a FleetPal without its Samsara
  connection, and this account has one. F14 stays in §5 as written, unbuilt, until a carrier
  without that connection needs it.
- **2026-11-16 · F15 — webhooks (`claude/fleetpal-f15-webhooks`, migration 0623).**
  - **The table.** `fleetpal_webhook_subscriptions` holds one row per event, its secret sealed with
    secretBox (`fleetpal.webhook_secret` AAD). There is one active row per event per org (partial
    unique index), and RLS is on with no policy.
  - **The receiver.** `POST /api/webhooks/fleetpal/:orgId` does five things in order:
    - verifies `sha256=` HMAC over `"{X-Fleetpal-Timestamp}.{raw body}"` with that event's secret;
    - refuses a signature more than 5 minutes off;
    - claims `X-Fleetpal-Delivery` in 0334's ledger;
    - answers FleetPal;
    - only then dispatches `fleetpal_sync`. In `inprocess` mode a dispatch runs the whole sweep
      first, and a sweep already running answers `conflict`, which is the coalescing.
  - **Nothing in a payload is written.** That is the whole answer to ordering (D-FP10).
  - **The switch.** `POST /api/integrations/fleetpal/instant-updates {on}`, admin-only under
    `fleetpal.connection`. ON takes a fresh sign-in. FleetPal has no DELETE, so OFF pauses each
    subscription (`is_active: false`) and keeps its secret, and ON reactivates a paused one before
    creating new. A secret that fails to store gets its subscription paused at once.
  - **The client** gained `send()`, attempted once and never retried: a POST that timed out may
    already have created a subscription whose secret we will never see.
  - **Events (8):** `work_order.opened|pended|closed|completed|canceled`, `pm_schedule.due_soon`,
    `defect.resolved`, `unit.status_changed`. Not `fault_code.*`, `fault_rule.applied`,
    `invitation.*` or `member.*`, per §2.8.
  - **Settings → FleetPal** gains an "Instant updates" card, which names `PUBLIC_API_URL` when it is
    missing. The page header no longer says it "never writes to FleetPal"; registering these is now
    the one thing it does there.
  - **Done-whens held, in `fleetpal/webhooks.test.ts`.** A forged signature is rejected and writes
    nothing ("rejects a forged signature, and writes nothing"). A replayed delivery is a no-op ("a
    replayed X-Fleetpal-Delivery is a no-op…"). An out-of-order retry writes only its own claim ("an
    out-of-order retry cannot overwrite newer state…").
  - **Mutations.** Four mutations of `webhooks.ts` were each caught: no HMAC check, no skew check,
    no duplicate check, and a missing `is_active` filter. The last one first survived, because the
    fixture ignored the filter; the fixture now answers on it.
  - **Owner acts to go live:** confirm `PUBLIC_API_URL` on the production API host, then Settings →
    FleetPal → Turn instant updates on.
- **2026-11-17 · F9d's screen — the Shop's Repair cost tab (`claude/fleetpal-repair-cost-tab`), no migration.**
  `/shop?tab=cost` (alias `/shop/repair-cost`, surface `maintenance.repair-spend.cost`, a child of the shop
  home like Repair bills, so a denial of the shop reaches it). Placement is D-FP3's: Maintenance, beside
  the ledger's Repair bills, never Finance.
  - **It opens where the ledger has been swept.** The current month always answers 409, so the tab reads
    `/fleetpal/coverage` over thirteen months first and opens on the newest run of printable months, at
    most twelve (`lastPrintableRun`, shared). That window is each end's fallback and is never written to
    the URL. A window the reader moves onto an unswept month prints the API's own sentence, which names
    the month, and no figure.
  - **Every figure is named** "With shop labour" / "Without labour (comparable to the ledger)" (D-FP18),
    on the phone's cards too (`card: "figure"` labels each value; `meta` printed two bare amounts). Each
    period row says "at least X%" (D-FP15): a week straddling a month end prints both months' figures,
    each named, and a year prints its lowest month's. The four tiles carry the window's total, the
    truck · trailer split, the not-matched amount and the not-matched unit count (D-FP14).
  - **One table at a time** (contract §9 rule 9): "By period" or "By truck or trailer" (`?view=units`),
    the latter paged 25 a page over the API's `limit`/`offset`. A truck's or trailer's row opens
    `/shop/units/:kind/:id`; a FleetPal unit we could not match opens nothing.
  - `RollupAnswer` moved from the API into `packages/shared/src/fleetpalRollup.ts`, so the web reads the
    contract the route sends instead of restating it; `sumMoney` keeps an unpriced window "—", never $0.
  - Tests: `ShopRepairCostPanel.test.ts` (the hook runs over a stubbed `apiFetch`), `repairCostRows.test.ts`,
    and `fleetpalRollup.test.ts` ("opens on the newest printable run, never on the unswept current
    month"). Five mutations each turned a test red: an inclusive `to` sent to the API, the 409 not
    mapped, a default window ignoring the bound, a year printing its highest month, and an unmatched unit
    opening a page.
  - Browser pass on a built bundle with raw-JSON route mocks at 390 and 834 px: no horizontal overflow,
    one table on screen (`docs/plans/maintenance/screenshots/f9d-repair-cost-*.png`).
  - **Not built in this step: the Vehicles list's "Next PM due" column.** The columns it would read do
    not carry what `pmStatus` needs to say "due soon", or to tell "can't tell" from "no schedule".
    Recorded as **Q11** in §6.2 with a recommendation, rather than shipping an overdue-only second rule.
- **2026-11-17 · Q11 answered (d); its migration.** `0628_vehicle_next_pm_verdict.sql` adds the nullable
  `vehicles.next_pm_verdict` (check: overdue · due · ok · unknown), with no writer or reader in the same merge
  (`lint:migration-ordering`). `truckPmVerdict` in `packages/shared/src/maintenanceDue.ts` is the rule the writer
  will use: the worst schedule's `pmStatus` verdict, then `unknown` if any schedule cannot be judged — "can't tell"
  is never "ok" — and null for no schedule. Two mutations each turned `maintenanceDue.test.ts` red (unknown read as
  ok; no schedule read as ok). Next merge: `projectPmDue` → `recordVehiclePmDue` writes it; the Vehicles list shows it.
- **2026-11-17 · Q11's writer and the Vehicles list's "Next PM due" column** (after 0628 reached staging).
  `projectPmDue` folds every schedule verdict `judgeSchedule` gave the truck, across all its FleetPal units,
  through `truckPmVerdict`, and `recordVehiclePmDue` writes `next_pm_verdict` with the due point, still only
  on change: a truck entering its warning window with the same due point is news and is written. The list
  reads the three columns on its own select (equipment section), and `NextPmCell` prints the verdict badge
  and the due point ("Due soon 12/01/2026 or at 120,000 mi"); no schedule is a dash. The words and tones
  moved into `features/maintenance/pmVerdictWords.ts`, shared with the truck's Due card, so "Due soon"
  means one thing on both screens; sorting puts overdue first and no schedule last. Three mutations each
  turned a test red: the writer ignoring a verdict-only change, the fold dropping unjudgeable schedules
  (the truck read "ok"), and "Can't tell" worded "OK".
- **2026-11-17 · F14 — a work order opens in full, with its receipts.** The owner: "we don't see receipts
  anywhere". Measured on production: all 5,881 work orders carry their number, and 4,433 vendor invoices
  carry theirs; 3,184 of the 3,215 purchase orders raised on a work order have at least one. The record
  was rendered only on a roadside repair (IC11). Now a row on the Shop's Work orders tab, and every open
  or past order on a truck's shop page, opens `WorkOrderDrawer`: the invoices (number, date, purchase
  order, amount; a credit reads negative), the jobs with their part and labour lines, and FleetPal's
  sync time. `?wo=` holds the open order. `GET /api/maintenance/work-orders/:id` (maintenance: view)
  finds the order by OUR row id inside the org and reads it through IC11's `readWorkOrderRecords`; the
  record's types moved to `packages/shared/src/workOrderRecordContract.ts`. Amounts are one order's own,
  never summed (D-FP27). FleetPal's API serves no files, so a scan of the paper invoice is not shown;
  an upload beside the record (Q-IC12 (b)'s) is the owner's call. Six mutations each turned a test red:
  the detail read losing its org filter, a credit printed positive, labour not in hours, the read running
  while closed, a row opening by reference instead of id, and a non-id reaching the database.
- **2026-11-18 · F15 go-live blocked by FleetPal's role policy, not by us.** PUBLIC_API_URL was set on
  production (2026-11-17 17:35Z, redeployed 18:01Z). The admin's "Turn instant updates on" registered none of
  the 8 events; nothing was stored and FleetPal lists 0 subscriptions. Measured with the carrier's key: the
  event catalogue lists all 8 keys and `GET /v1/webhook-subscriptions/` answers 200, but any POST — even a
  body that cannot validate — answers **403 "Access denied by policy \"webhook-subscriptions\""**. FleetPal
  keys carry their user's role, and that role may read but not write subscriptions. **Owner action: ask
  FleetPal support to allow webhook subscriptions for the key's user (or issue a key from a user who may),
  store it under Settings → FleetPal, and turn instant updates on again.** The page had dropped FleetPal's
  reason and printed only the event names; it now prints the reason once, and a 403 says who to ask
  (`subscribeFailure`). Mutation: matching 401 instead of 403 turned `webhooks.test.ts` red.
- **2026-11-18 · F16 — a work order's scanned bills, and the roadside page opens the work order.** The owner:
  on the roadside inspection page "we can see work order numbers but we are not able to see the work order
  itself, and we can't see whether a receipt is attached". Measured against FleetPal's LIVE spec
  (`GET /v1/openapi.json`, 174 paths — our copy has 71): `POInvoice.attachments` exists, each a PDF with a
  pre-signed DigitalOcean Spaces link (`X-Amz-Expires=3600`). 358 of 365 invoices updated since 10-01 carry
  one; by invoice month, 85–100% since 2025-04 (Jan–Feb 2025 ~30%). Work orders themselves carry no files;
  `/v1/purchase-orders/{id}/pdf` is the PO, not the bill, and is not used. Built (D-FP28, no migration):
  `invoiceId` on `WorkOrderInvoice`, `id` on `WorkOrderDetailDto`; `GET /work-orders/:id/files`,
  `GET /work-orders/:id/files/:invoiceId/:index`, `GET /fleetpal-work-orders/:fleetpalId` (all
  `maintenance: view`); the drawer moved to `apps/web/src/components/` (the roadside feature may not import
  maintenance's), lists "Open bill (PDF)" under each invoice, and says not-connected / unreachable instead of
  "no bill". `RepairUnitDecision` opens it from every candidate and from the recorded decision, shown to
  `canView("maintenance")`. Four mutations each turned a test red: dropping the invoice-on-this-order check,
  sending a key to the signed link, listing no files whatever FleetPal said, and showing the button to a
  reader without maintenance view. Open: Q12 (freeze a copy at certification), Q13 (spec refresh, F16b).
- **2026-11-18 · Owner ruled Q12 (a) and Q13 (a)** ("proceed as recommended"). Q12: at certification, a
  roadside repair copies each file on the accepted work order's invoices into document storage beside the
  rendered record — append-only, evidence rules, its own migration (F16c). Q13: the spec copy is refreshed
  (F16b, below).
- **2026-11-18 · F16b — the spec copy is FleetPal's live document (Q13 (a)).** `docs/FleetPal/Fleetpal API.json`
  replaced from `/v1/openapi.json` (174 paths, 961,701 bytes), manifest regenerated; the 28 new fields on
  Unit, WorkOrder, JobItem, PMSchedule, Interval, Part, Vendor, Shop, POInvoice and POPayment are modelled
  as optional and stored nowhere (no enum moved). `fleetpalInvoiceFilesSchema` now builds on the gated
  `fleetpalPoInvoiceSchema`, so a vendor rename of `attachments` fails `lint:fleetpal-contract`. A new test
  pins that the invoice sweep never carries a signed link into a row; mutation: mapping `attachments` into
  the staged row turned it red.
- **2026-11-28 · Audit: "as a regular user I have no clue what is going on" → built as proposed.**
  Measured on production: all 17 resources syncing without error, 545 units (2 unmatched), 5,979 work
  orders. The data was there and no page said what it added up to. Four findings, two PRs:
  - **Ghost defects (#2727).** 92 held open against FleetPal's 69. All 23 extra came back from
    `GET /v1/defects/{id}/` as resolved (most 2026-10-24, detected as early as 2022). The two-halves
    sweep could not see a defect found long ago and resolved later. Added a third half: re-read by id
    every defect still held open that the open walk left out (`rereadHeldOpen`, ≤ 100 a run, a 404 left
    as it is).
  - **Shop Summary tab (this PR).** The Shop page opens on it: counts of every list, each opening that
    list; the newest two SWEPT months of repair cost, each with its McLeod share (D-FP4, never
    month-to-date) and the waiting month named; the ten costliest units with cost per mile. Cost per
    mile is now on the roll-up's returned page only (`fillCostPerMile`), whole-month windows only,
    labour in, the same IFTA read as `readUnitCost`.
  - **FleetPal cleanup tab (this PR).** `GET /api/maintenance/fleetpal-cleanup`: COMPLETED orders older
    than 7 days that were never CLOSED (90) and OPEN/COMPLETED orders with no description (31). The
    224 repairs without an odometer looked like a third category and were all trailers, so they are not one.
  - **Repair cost in plain words.** "Repair cost" (labour in, D-FP18's headline) leads; "Without shop
    labour" appears under its own name behind Figures → Compare with McLeod; "Ledger seen" is now "Bills
    found in McLeod" and stays on screen either way (D-FP4).
  - **Not done, needs the owner:** webhooks (F15) are still off. 0 subscriptions on production.
    Confirm `PUBLIC_API_URL`, then Settings → FleetPal → Turn instant updates on.
