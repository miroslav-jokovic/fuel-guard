# Equipment items — pick what you bought instead of typing it again (2026-12-01)

Truck inventory only (`DRIVER-EQUIPMENT-AND-UNIT-TAGS-PLAN.md` §0): the equipment a truck, trailer or
driver carries. Shop parts are FleetPal's and are not touched here.

## 0. The request and the ruling

Owner, 2026-12-01: *"When we click Add equipment we need the option to create a new item. Even for
tablets — if we created a Tablet that is the same model, it should be in a list we can select. Now we
have to create this every time. Same for the other inventory items."* After the analysis below: *"ok
proceed as proposed"* — which answers Q-EI1–Q-EI3 with their recommendations (§4).

Also corrected the same day: the tablets' **$1.00 cost is real** — the device is bought with the AT&T
plan. It is not a placeholder and is not to be cleared.

## 1. Measured reality and the research

**Production, 2026-12-01** (read-only): 1 type (Tablet, held by drivers), 44 tablets, every one with a
driver, an IMEI and a label; 0 kit rules, 0 bills, 46 movements. One physical product — every IMEI
starts with the same model code (TAC `01679000`) — yet the model is spelled `TCL8189R` on 37 and
`8189R` on 7, and the warranty was typed as 365 days on 39, 396 on 4, 0 on one and −7 on one. Two
levels (type, piece) and nothing between them: every Add equipment retypes maker, model, cost and
warranty, and the answers drift.

**How established inventory systems model it** — all of them keep a third level, a template:

| System | Kind | **Template (what you buy)** | The physical thing |
|---|---|---|---|
| Snipe-IT | Category | **Asset Model** — never checked out; each asset belongs to one | Asset (tagged) |
| ServiceNow | Model Category | **Hardware Model** — product facts common to all its assets | Asset record |
| Odoo | Product category | **Product Template** — carries the tracking mode | Serial / lot |
| Fleetio | — | Tool record with purchase price, linked to a vehicle or contact | — |

They agree that (a) the template decides tracking — one by one with a serial, or by quantity, or
consumed (Snipe-IT Accessories/Consumables, Odoo "By Quantity", ServiceNow consumable models);
(b) shared facts live on the template and a piece adds only what is its own (serial, IMEI); (c) adding
a piece starts with "pick the item", with "new item" in the same list.

Sources: [Snipe-IT overview](https://snipe-it.readme.io/docs/overview),
[ServiceNow model categories vs consumable models](https://www.servicenow.com/community/sam-forum/model-categories-vs-consumable-models/m-p/1341443),
[ServiceNow consumable tracking](https://www.servicenow.com/community/ham-forum/consumable-asset-tracking-best-practices/td-p/2675117?nobounce=),
[Odoo serial numbers](https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/inventory/product_management/product_tracking/serial_numbers.html),
[Fleetio tools](https://www.fleetio.com/solutions/tool-and-equipment-management-software).

## 2. Decisions

| ID | Decision | Why |
|---|---|---|
| **D-EI1** | **Three levels: Type → Item → piece.** `equipment_items` is new; a piece (`inventory_assets`) names one through `item_id`. Optional on the piece, so nothing already on file breaks. | §1: every system surveyed; the 44 tablets show what two levels cost. |
| **D-EI2** | **Tracking and holder stay the TYPE's.** An item names its type and reads `serialized` / `held_by` through it; it never carries a copy. | A copy is a second source of truth that disagrees the first time a type is edited. |
| **D-EI3** | **A piece's type is its item's type, by key.** Composite FK `(item_id, asset_type_id, org_id)`; an item's type cannot change while pieces point at it. | Makes "a Tablet piece filed under a Strap item" and cross-org references impossible, whoever writes. |
| **D-EI4** | **The item holds warranty MONTHS; the piece holds its own DATE**, derived as bought + months when added. | A warranty runs from the day that piece was bought; a typed date is how −7 days happened. |
| **D-EI5** | **The piece keeps its own maker, model, cost and warranty**, copied from the item on add, editable after. | The piece is the record of what THAT one was; editing the item next year must not rewrite last year's cost. |
| **D-EI6** | **TAC on the item; a scanned IMEI picks the item.** One item per TAC per org. | The IMEI's first 8 digits are the device model (3GPP TS 23.003); `tacMatch.ts` already guessed from siblings — now it is exact. |
| **D-EI7** | **Item names are unique per org, case-blind; archiving hides, never frees, a name.** Deleting is allowed only for an unused item. | A freed name would make old pieces appear to belong to a new product. |
| **D-EI8** | **Who may create and edit items: the people who may add equipment today** (maintenance section, manage) — Q-EI2. | Same act, same permission; no second role list. |

## 3. Steps

### EI1 — Items: schema and backfill — *migration 0688* (this PR)
`equipment_items` (type, name, maker, model, default cost, warranty months, vendor, TAC, notes,
archived_at) with RLS on and no client policy; `asset_types` gains `(id, org_id)`; `inventory_assets`
gains `item_id` (no reader in this merge — `lint:migration-ordering`). Backfill: pieces with a model are
grouped by (org, type, maker, model without the maker's prefix) into one item each; pieces are linked,
their model spelling made the item's, their warranty re-derived. On production: one item,
*TCL 8189R Tablet*, 44 pieces, $1.00, 12 months, TAC 01679000. Matrix: `equipment-items.test.mjs`.

### EI2 — Items in Add equipment, and an Items list — *no migration*
- Shared contract `equipmentItemContract.ts` (input, DTO, `pieceDefaultsFromItem` — the one function
  that turns an item + purchase date into a piece's fields, used by the API and the form).
- API: `GET/POST/PATCH /inventory/items`, archive/unarchive, delete-if-unused; asset create/edit accept
  `itemId`; the scan resolver answers an IMEI with its item by TAC. Errors mapped by index name.
- Add equipment: the first field after the sticker is **Item** — a searchable list grouped by type,
  with **+ Create new item** at the bottom, which opens a short item form in the same drawer and returns
  with it selected. Picking an item fills type, maker, model, cost and the warranty date (from the
  purchase date). *Save and add another* keeps the item. A scanned IMEI whose TAC is known selects
  the item.
- Equipment › **Items** list: name, type, maker/model, cost, warranty, pieces count; edit, archive.
  Rename the backfilled item to "TCL 8189R Tablet (AT&T)" here (Q-EI3).

### EI3 — Counted items (straps, triangles, seals) — *one migration*
Quantity holdings per (item, holder) with a quantity ledger, one writer, idempotent on a client id,
append-only, org by key; reasons gain *used* and *replaced*. Add 40 straps in one save, move N, mark
used. Kit checks compare a number with a number. This is the step that makes non-tablet equipment
practical (one row per strap does not survive a fleet of 529 units).

### EI4 — Starting items for the standard kit — *no migration*
The standard kit (`inventoryKitCatalogue.ts`) offers one item per kit type in the same one-tap flow it
already uses for types, so a shop starts with extinguisher, triangles, straps, load bars… as items.

## 4. Open questions

| ID | Question | Candidates | Recommendation / ruling |
|---|---|---|---|
| **Q-EI1** | Link the 44 tablets to one item and correct the spelling and warranties? | (a) Yes, warranty = bought + 12 months. (b) Link only, leave the typed values. | **RULED 2026-12-01: (a)** ("proceed as proposed"). Done by 0688. |
| **Q-EI2** | Who may create items? | (a) Same as adding equipment (maintenance › manage). (b) Admins only. | **RULED 2026-12-01: (a).** D-EI8. |
| **Q-EI3** | Does the plan belong in the item's name? | (a) Yes — "TCL 8189R Tablet (AT&T)"; the same device without a plan is a second item at its own price. (b) No. | **RULED 2026-12-01: (a).** The backfill names it "TCL 8189R Tablet" (a migration cannot know the plan); renamed on the Items list in EI2. |

## 5. Progress log

- **2026-12-01 — EI1** (`claude/equipment-items-m1`): migration 0688 + matrix (27 checks: backfill on
  production's shape, type and org by key, names, TAC, RLS). Plan written.
