import { type DataTableColumn } from "@silvicom/ui";
import { NOTES_COLUMN } from "@/components/notes/notesColumn";

/**
 * The roster's column catalogue.
 *
 * Its own module because two surfaces read it and neither may derive it from the other: the table
 * renders the columns the reader kept, and the column picker in the page's toolbar has to offer the
 * ones they turned off — which the table, by definition, is no longer holding. One list, two
 * readers (R3b).
 *
 * ⚠ The FIRST entry is the identifier: `useTableColumns` refuses to hide it and `DataTableCards`
 * makes it the card heading. Reordering this array is therefore a product decision, not a tidy-up.
 *
 * `card:` is where each column stands on a phone (SMALL-SCREENS-PLAN.md D-SM2, A3, 2026-11-14): the
 * name, the duty line under it (HOS, truck, place), the three expiry dates a reader compares down the
 * roster, and the rest behind the card's disclosure. Until then a driver was twelve stacked fields.
 */
export const DRIVER_ROSTER_COLUMNS: DataTableColumn[] = [
  {
    key: "full_name",
    card: "title",
    label: "Name",
    sortable: true,
    width: "xl",
    cellClass: "font-medium text-ink",
  },
  {
    key: "samsara_username",
    card: "detail",
    label: "Driver ID",
    sortable: true,
    width: "md",
    cellClass: "text-ink-secondary",
  },
  /**
   * Texts and calls consent (ORC-CN4, owner 2026-12-06): agreed, said no, or how far the form got — the column
   * Dispatch and Safety sort to see who to call. Early in the row so it is on screen at 1440 px; dropped for a reader
   * outside the consent sections (`useRosterConsent.columns`), whose read the API would refuse.
   */
  { key: "consent", label: "Consent", sortable: true, width: "lg", card: "detail" },
  { key: "current_hos_status", label: "HOS status", sortable: true, width: "md", card: "sentence" },
  {
    key: "current_hos_vehicle",
    card: "sentence",
    label: "Current truck",
    width: "md",
    cellClass: "text-ink-secondary",
  },
  {
    key: "current_location",
    card: "sentence",
    label: "Location",
    sortable: true,
    width: "lg",
    cellClass: "text-ink-secondary",
  },
  { key: "app_access", label: "App access", width: "md", card: "detail" },
  /**
   * The §391.51 file in one cell (UNIT-FILES-PLAN UF4b, D-UF7): the state chip, the newest scans,
   * "+N". It REPLACES two columns this catalogue carried until 2026-10-20 — `qualification` (the
   * OK / Blocked / Due 12d badge, D3) and `documents` (the "8/17" scans-filed count, R5, D-ROS8) —
   * because both summarised the same file from the same rollup, and a reader scanning the roster
   * asked one question of the pair: is this driver's file in order, and what is on it. The chip
   * answers the first, worst state first (`fileChip`, the same word a truck's cell uses); the thumbs
   * answer the second. Nothing is summarised twice.
   *
   * Reads `GET /api/compliance/overview`'s rollup — `state`, `counts`, `papers` — projected from the
   * very file the driver's own page renders, so the chip, the dates beside it and the page cannot
   * disagree. A stored `?hide=` that still names a removed key is harmless: `useTableColumns` keeps
   * what it finds in this list and ignores the rest.
   */
  // Sortable since DQ-INTO-DRIVERS-PLAN DD1: worst file first, then soonest due (`sortRoster`).
  { key: "file", label: "File", width: "lg", sortable: true, card: "detail" },
  /**
   * The office's notes on the driver (UNIT-NOTES-PLAN D-UN12): count and age, a click opens the drawer.
   * Shown by default — a hidden-list (`useTableColumns`) means every reader gets it, and a saved view
   * that names `hide=` keeps hiding only what it named. The page drops it for a reader without the
   * `notes` surface (D-UN14), so the picker never offers a column the API would refuse.
   */
  NOTES_COLUMN,
  /**
   * The three §391.51 expiry columns (R4, D-ROS9).
   *
   * They read the SAME `GET /api/compliance/overview` rollup the File cell beside them reads —
   * `DriverOverviewRow.requirements`, projected from the very file the driver's own page renders.
   * So a date here, the chip beside it and the driver page cannot disagree: there is one
   * calculation, not three. Never `drivers.cdl_expires_at`, which is a display field even when
   * McLeod is the one writing it.
   *
   * Pinned by "counts days to expiry the same way the queue does, so the two cannot disagree" in
   * packages/shared/src/dqFile.test.ts.
   */
  { key: "cdl_expiry", label: "CDL expires", width: "md", sortable: true, card: "figure" },
  { key: "medical_expiry", label: "Medical expires", width: "md", sortable: true, card: "figure" },
  { key: "hazmat_expiry", label: "Hazmat expires", width: "md", sortable: true, card: "figure" },
  {
    key: "phone",
    card: "detail",
    label: "Phone",
    width: "lg",
    cellClass: "text-ink-secondary tabular-nums",
  },
  /**
   * The email the consent form and a unit's papers go to (OPERATIONS-ORCHESTRATOR-PLAN D-ORC114–D-ORC116),
   * with the shared rule's "Looks cut off" badge, so the "Email to fix" filter's rows say what is wrong
   * without opening each driver. Until ORC-EM2 the email was shown nowhere in the web app.
   */
  { key: "email", card: "detail", label: "Email", width: "lg", cellClass: "text-ink-secondary" },
  {
    key: "vehicles",
    card: "detail",
    label: "Vehicles",
    width: "lg",
    cellClass: "text-ink-secondary",
  },
  { key: "status", label: "Status", sortable: true, width: "sm", card: "status" },
];
