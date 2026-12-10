# RW-F · F#13 — a credit bill is refused by name (lane F)

**Ruling:** MAIN's audit rulings 2026-12-09, lane F item 8: "F#13 refuse a credit by name".

**What was wrong:** a bill with a negative amount reached `ensureInvoice`. There `fleetpalInvoiceCreateSchema`'s `amount: nonnegative()` threw a ZodError, which surfaced as a generic error. Worse, the work order and jobs had already gone out by then, so the run ended `unconfirmed` instead of a clear refusal.

**What the spec says** (`docs/FleetPal/Fleetpal API.json`, read 2026-12-09):
- `PurchaseOrderRequest.type` — "`CREDIT` for a return or credit note. Only `STANDARD` and `CREDIT` orders are raised here".
- `POInvoice.type` — "a credit order holds one invoice, a `CREDIT`. A `CREDIT` still carries a positive `amount`; the type is what gives it its sign."

So a credit is its own CREDIT purchase order, not an invoice on a work order's purchase order, and lane F writes no credit order.

**What changes:**
- `preflight.ts`: a bill with `amount < 0` is refused `bill_is_a_credit: …` in the gate, before FleetPal, in Shadow and in `on` alike (F#3's gate).
- A $0 bill is unchanged.
- Whether lane B should draft a credit at all is lane B's (audit F#13 "+ B: no credit drafts").

**Test:** `actions.test.ts`, "a negative bill stops before FleetPal with bill_is_a_credit, never a generic error mid-run".
