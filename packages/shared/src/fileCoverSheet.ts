import { z } from "zod";
import { parseCoverSheetPayload } from "./driverCoverSheet.js";
import { isRecordId, recordId } from "./recordId.js";

/**
 * Scan cover sheets for every subject a paper file belongs to — a driver, a truck, a trailer or the
 * Company (UNIT-PAPER-INTAKE-PLAN D-UPI1/D-UPI2, owner ruling 2026-12-01). Intake cuts a scanned stack at
 * each sheet; every page after it, up to the next, is that subject's, so one stack may mix drivers' folders,
 * trucks' and trailers' papers and the Company's fleet policy.
 *
 * ── TWO PAYLOADS, ONE PARSER ─────────────────────────────────────────────────────────────────────
 * A driver's sheet has said `SILDQF1:<uuid>` since PI1 (`driverCoverSheet.ts`, D-PI1), and sheets already
 * printed must keep working, so drivers keep it. A unit's or the Company's says
 * `SILFILE1:<tractor|trailer|organization>:<uuid>` — the subject type travels in the code, because a
 * truck's and a trailer's ids live in two tables and a uuid alone does not say which. D-PI1's reasons
 * carry over: a sheet is a separator printed for one scan, not the shop's door-jamb label (`SIL1:VEH`,
 * 0531 — two units have one, measured 2026-12-01), and units have no merge function, so there is no
 * cascade list to forget. `parseTag` refuses both (its prefix is `SIL1`); retail symbols are digits.
 *
 * The id is not a secret: intake checks it is the uploader's own organization's truck, trailer or self
 * before a page is assigned, and a sheet that names anything else still ENDS the previous run (PI2's rule).
 */
export const FILE_COVER_SHEET_PREFIX = "SILFILE1";

export const COVER_SHEET_SUBJECT_TYPES = ["driver", "tractor", "trailer", "organization"] as const;
export type CoverSheetSubjectType = (typeof COVER_SHEET_SUBJECT_TYPES)[number];
/** The subjects printed with `SILFILE1` — a driver's sheet keeps `SILDQF1`. */
export const FILE_COVER_SHEET_SUBJECT_TYPES = ["tractor", "trailer", "organization"] as const;
export type FileCoverSheetSubjectType = (typeof FILE_COVER_SHEET_SUBJECT_TYPES)[number];

export interface CoverSheetSubject {
  subjectType: CoverSheetSubjectType;
  id: string;
}

const isFileSubjectType = (v: string): v is FileCoverSheetSubjectType =>
  (FILE_COVER_SHEET_SUBJECT_TYPES as readonly string[]).includes(v);

/** The QR payload for a truck's, trailer's or the Company's sheet. The only place the string is built. */
export function formatFileCoverSheetPayload(subjectType: FileCoverSheetSubjectType, id: string): string {
  if (!isFileSubjectType(subjectType)) throw new Error(`Refusing to print a cover sheet for a "${subjectType}".`);
  if (!isRecordId(id)) throw new Error(`Refusing to print a cover sheet for "${id}": not a record id.`);
  return `${FILE_COVER_SHEET_PREFIX}:${subjectType}:${id.toLowerCase()}`;
}

/** Whose papers a scanned sheet says follow it — any of our sheets, driver's or not — or null. */
export function parseAnyCoverSheet(text: string): CoverSheetSubject | null {
  const driverId = parseCoverSheetPayload(text);
  if (driverId) return { subjectType: "driver", id: driverId };
  const [prefix, type, id, ...rest] = text.trim().split(":");
  if (rest.length || prefix?.toUpperCase() !== FILE_COVER_SHEET_PREFIX || !type || !id) return null;
  const subjectType = type.toLowerCase();
  if (!isFileSubjectType(subjectType) || !isRecordId(id)) return null;
  return { subjectType, id: id.toLowerCase() };
}

/** Two sheets name the same subject. */
export const sameCoverSheetSubject = (a: CoverSheetSubject | null, b: CoverSheetSubject | null): boolean =>
  a != null && b != null && a.subjectType === b.subjectType && a.id === b.id;

/**
 * Sheets in one print. One letter page each; a 50 MB stack holds ~250–500 pages (`PAPER_STACK_MAX_BYTES`'s
 * reasoning), so a hundred units at ~3 papers each is already more than one scan file. The cap stops a
 * "select all 529 units" print the office could never stack in one go, not a real batch.
 */
export const UNIT_COVER_SHEETS_MAX = 100;

/** `POST /api/compliance/unit-cover-sheets`: trucks, trailers and, optionally, one Company sheet. */
export const unitCoverSheetRequestSchema = z
  .object({
    tractorIds: z.array(recordId()).max(UNIT_COVER_SHEETS_MAX).default([]),
    trailerIds: z.array(recordId()).max(UNIT_COVER_SHEETS_MAX).default([]),
    company: z.boolean().default(false),
  })
  .refine((r) => r.tractorIds.length + r.trailerIds.length + (r.company ? 1 : 0) >= 1, "Choose at least one unit.")
  .refine((r) => r.tractorIds.length + r.trailerIds.length <= UNIT_COVER_SHEETS_MAX, `Print at most ${UNIT_COVER_SHEETS_MAX} sheets at a time.`);
export type UnitCoverSheetRequest = z.infer<typeof unitCoverSheetRequestSchema>;
