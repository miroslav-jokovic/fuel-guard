import type { RequirementRow } from "./requirementRow";

/**
 * The arithmetic of `SubjectFile` — kept out of the component so it is tested as plain functions
 * (DRIVER-PAGE-REDESIGN-PLAN §5).
 *
 * "On file" is a paper the file can stand on today: `current` or `expiring`. An expiring paper is
 * still on file; it is ALSO counted as expiring, because that is the next thing the office does.
 * An advisory row (tracked, not required — D8) renders but counts in no total: it is not one of the
 * file's N, and "17 of 16" would be the result.
 */
export interface PaperFolder {
  group: string;
  label: string;
  rows: RequirementRow[];
  onFile: number;
  required: number;
}

const onFile = (r: RequirementRow): boolean => r.state === "current" || r.state === "expiring";

/** "4 of 16 on file · 1 expiring · 11 missing" — a zero part is left out; null for an empty file. */
export function fileSummary(rows: readonly RequirementRow[]): string | null {
  const required = rows.filter((r) => !r.advisory);
  if (!required.length) return null;
  const count = (state: RequirementRow["state"]) => required.filter((r) => r.state === state).length;
  const parts = [
    `${required.filter(onFile).length} of ${required.length} on file`,
    count("expiring") ? `${count("expiring")} expiring` : null,
    count("expired") ? `${count("expired")} expired` : null,
    count("missing") ? `${count("missing")} missing` : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

/**
 * The rows as folders, in the catalogue's group order and the catalogue's item order. A group the
 * catalogue names but no row carries (hazmat on a carrier without the module) is not drawn; a row
 * whose group the labels do not name still shows, last, under its own key — a paper is never
 * dropped from view because a label map lagged the catalogue.
 */
export function paperFolders(rows: readonly RequirementRow[], groupLabels: Record<string, string>): PaperFolder[] {
  const order = [...Object.keys(groupLabels), ...rows.map((r) => r.group).filter((g) => !(g in groupLabels))];
  const seen = new Set<string>();
  const folders: PaperFolder[] = [];
  for (const group of order) {
    if (seen.has(group)) continue;
    seen.add(group);
    const inGroup = rows.filter((r) => r.group === group);
    if (!inGroup.length) continue;
    const required = inGroup.filter((r) => !r.advisory);
    folders.push({ group, label: groupLabels[group] ?? group, rows: inGroup, onFile: required.filter(onFile).length, required: required.length });
  }
  return folders;
}
