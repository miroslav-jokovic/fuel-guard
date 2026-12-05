import type { DqItemState } from "@silvicom/shared";

/**
 * One item of a file — a driver's, a truck's or a trailer's — as every file view draws it: the table
 * (`RequirementTable`) and the paper cards (`SubjectFile`, DRIVER-PAGE-REDESIGN-PLAN §5). It lives in
 * a .ts file so plain TypeScript (`subjectFile.ts`) can read it; it moved here from the table's own
 * script block, unchanged, when the cards became its second reader.
 */
export interface RequirementRow {
  key: string;
  label: string;
  group: string;
  state: DqItemState;
  evidenceDate: string | null;
  goodUntil: string | null;
  expiryUnknown: boolean;
  documentId: string | null;
  documentUrl: string | null;
  /**
   * The 40 KB derivative for the cell (B4). An image falls back to its original until the derive job
   * runs; a PDF has one only once its page-1 thumb is derived (D-UF10), and shows "View" until then.
   */
  documentThumbUrl: string | null;
  documentIsImage: boolean;
  /** Phase G (D-DQ15): state visible to everyone; evidence and capture hidden when THIS reader
   *  may not read the requirement's evidence kinds — resolved by the caller, per reader. */
  restricted: boolean;
  /** Tracked-not-required (D8): renders only because evidence exists; labelled as such. */
  advisory: boolean;
  /**
   * A line under the state, when the state alone misleads (UNIT-FILES-PLAN D-UF3): a truck's item
   * with no paper but McLeod's typed date reads "Date only, no paper — 11/01/2026". A driver's rows
   * never set it.
   */
  note?: string | null;
}
