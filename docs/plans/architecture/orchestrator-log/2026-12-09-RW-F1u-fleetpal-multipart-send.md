# RW-F1u — FleetPal multipart send (lane F, 2026-12-09)

Ruling: D-RW51 (MAIN) — lane F may edit `apps/api/src/modules/fleetpal/client.ts` to add a `multipart/form-data`
send, attempted once, under the same deadline and request log as `send`; `writerOfClient.upload` uses it; no second
HTTP path. Builds on D-RW34. Recorder-only: no request was sent to FleetPal's live API (RB1 + RB8 still open, RW-F0
not run).

## What the code depends on, and where it was verified

| Fact | Source |
|---|---|
| `POST /v1/purchase-order-invoices/{id}/attachments` takes `multipart/form-data` | `docs/FleetPal/Fleetpal API.json`, path's `requestBody.content` |
| The body has ONE required part, named `file` (`format: binary`) | same file, `components.schemas.POInvoiceAttachmentRequest` |
| A success is `200` with the invoice (`POInvoice`); 400/401/403/404/429 as every other write | same path's `responses` |
| FleetPal takes no idempotency key, so a write is attempted once | REPAIR-WORKER-PLAN.md §FleetPal calls; `client.ts` "A write is attempted ONCE" |
| The only caller is `steps.ts`'s attach step, which looks the file up on the invoice by name before uploading | `apps/api/src/modules/fleetpal/write/steps.ts` (`attachments … some(a.filename === name)`) |

## What changed

- `FleetpalClient.sendFile(path, field, file, schema)`: builds a `FormData` with one part and goes through the same
  private `request` as `send` — `maxRetries` 0 for a write, the same `AbortController` deadline, the same `log` entry,
  the same `FleetpalError` from `errorFromResponse`. No `Content-Type` of ours on a multipart body: `fetch` writes it
  with the boundary.
- `writerOfClient(...).upload` = `client.sendFile(path, "file", file, schema)`; the "not built (BLOCKED-ON MAIN)" throw
  is gone.
- `fakeFleetpal.ts` no longer overrides `upload`: the attachment route lives in its `fetchImpl`, so the recorder tests
  exercise the real client's multipart path end to end.

## Tests

- `client.test.ts` "sending a file": the part's name, filename, type and bytes; no Content-Type of ours; a 503 not
  retried by a client that retries reads; a hung upload deadlined and not retried; the same error as a JSON write.
- `actions.test.ts` "the production writer": an upload is one POST with the `file` part, never retried.
- Unchanged and still green: the attach steps over the fake (file already on the invoice is not uploaded again).

## Still blocked (not this step)

- Lane B's `readBillBytes` (RW-B3) feeds `BillFilePort`.
- Lane W's `readRepairWorkOrderApproval` export and the DTO's `priority` / `repairPriorityClass` / `started`.
- RW-F0 (a real call) waits for RB1 + RB8 + the owner.
