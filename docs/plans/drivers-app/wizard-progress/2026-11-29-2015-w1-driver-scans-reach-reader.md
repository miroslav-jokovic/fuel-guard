# 2026-11-29 — W1: a driver's stop document reaches the reader

- A stop action the database records with a document photo (`isDocumentSlot`, today `bol`) queues one
  `stop_document_read` job per document slot (`modules/loads/stopDocumentRead.ts`, hooked in `routes/meLoads.ts`).
- The job files every page of that stop slot, in capture order, as a reader source with `origin = 'driver_scan'`,
  `origin_ref` = the `load_stop_photos` id and `matched_driver_id` (`document-reading/intake/driverScan.ts`;
  `IntakeJob.origin`). It reuses an identical sender assembly when it runs twice (`senderAssemblyFor`). It then
  requests a `shipping_document` read with `reuseDone`.
- No migration: 0448 already allows `driver_scan`. No link table: stop → photo → source → assembly → read is a join.
- The read's gate and budget are the existing `shippingDocumentReadGate` (HazmatGuard + hazmat policy budget).
- Not yet: the verdict checks (W4), POD (W2), the hazmat proposal (W6), and the hazmat capture path (W5).
- Tests: `stopDocumentRead.test.ts` (8), `intake.test.ts` (+1, origin), `assemblies.test.ts` (+2, reuse),
  `meLoads.test.ts` (+1, route dispatch). Mutations: removing the org filter and removing the document-slot filter
  each turn tests red.
