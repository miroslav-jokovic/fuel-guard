import { DQ_ITEMS } from "./dqCatalogue.js";
import { hazmatTrainingGoodThrough } from "./qualificationGate.js";

/**
 * The hazmat training an office person is asked for (LOAD-WIZARD-PLAN Q-LW6 (b)) — the driver file's own training
 * items, read from `DQ_ITEMS` rather than restated, so a type added for drivers is asked of the office too.
 */
export const OFFICE_TRAINING_ITEMS = DQ_ITEMS.filter((i) => i.evidenceKinds.includes("hazmat_training"));

export interface OfficeTrainingLine {
  key: string;
  /** "General awareness" — the item's label without the shared "Hazmat training — " prefix. */
  label: string;
  /** Last day it counts (§172.704(c)(2)), or null when not on file. ISO date. */
  goodThrough: string | null;
  current: boolean;
}

/** Per required type: the newest issued row's last good day, judged on `today`. Pure; the card and the drawer read it. */
export function officeTrainingLines(
  rows: readonly { training_type: string | null; issued_at: string | null }[],
  today: string,
): OfficeTrainingLine[] {
  return OFFICE_TRAINING_ITEMS.map((item) => {
    const issued = rows.filter((r) => r.training_type === item.trainingType && r.issued_at).map((r) => r.issued_at!).sort().at(-1);
    const goodThrough = issued ? hazmatTrainingGoodThrough(issued) : null;
    return { key: item.key, label: item.label.replace(/^Hazmat training — /, ""), goodThrough, current: goodThrough !== null && goodThrough >= today };
  });
}
