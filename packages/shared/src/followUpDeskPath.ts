import { FOLLOW_UP_DESK_SURFACES, type FollowUpDeskSection } from "./followUpDesks.js";
import { SURFACES } from "./surfaceCatalogue.js";

/**
 * A desk's page, read from the screen catalogue — never a path written beside it (ORC-K6b, the C4 reach ruling (a)).
 *
 * It lives in its own file, not in followUpDesks.ts, because the catalogue reads `FOLLOW_UP_DESK_SECTIONS` from
 * followUpDesks.ts at load time (ORC-R2b's `ops.review` gate, `manageAny(FOLLOW_UP_DESK_SECTIONS)`). With this
 * function in followUpDesks.ts the two modules imported each other, and whichever loaded first saw the other's
 * constants undefined — the gate's `sections` came out undefined and the ops.review tests failed in CI (2026-12-03).
 */
export function followUpDeskPath(desk: FollowUpDeskSection): string {
  const s = SURFACES.find((x) => x.key === FOLLOW_UP_DESK_SURFACES[desk]);
  if (!s) throw new Error(`follow-up desks: no screen "${FOLLOW_UP_DESK_SURFACES[desk]}" in the catalogue`);
  return s.path;
}
