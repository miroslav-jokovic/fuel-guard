import type { SupabaseClient } from "@supabase/supabase-js";
import { displayNameFor } from "../../lib/memberLabels.js";
import type { OrientationVideoError } from "./orientationVideos.js";
import { liveInvitation } from "./orientationVideosApplicant.js";

/**
 * "Watched in the office" — the applicant watched the orientation videos at the desk, and the office records it
 * (ADD-AND-SEND-PLAN.md AS-5, D-AS3; the column is 0671's).
 *
 * ── THE SAME ROW THE APPLICANT'S TICK WRITES, SIGNED BY THE OFFICE ────────────────────────────
 * An `orientation_video_attestations` row, so the checklist's "Orientation videos" step reads it exactly as it
 * reads the applicant's own tick (`readOrientationVideoFacts` folds every row) — no second source the fold
 * would have to learn. What differs is who signs: `recorded_by` is the office user and `signer_name` is their
 * name, never the applicant's, because the office is the one making the statement. The insert trigger still
 * checks every id is a live video of this carrier and snapshots them (OV024 when the list moved).
 *
 * ⚠ Needs the live invitation: `invitation_id` is NOT NULL (0539). "Add" (AS-4) creates one for every new
 * applicant, so only somebody nobody added is refused — and told to add them.
 *
 * ⚠ EVERY QUERY ORG-FILTERS ITSELF (`orientationVideosOffice.test.ts`).
 */
export async function recordVideosWatchedInOffice(
  admin: SupabaseClient,
  orgId: string,
  driverId: string,
  actor: { userId: string; email: string | null; role: string | null },
  videoIds: readonly string[],
): Promise<{ attestedAt: string } | OrientationVideoError> {
  const { data: driver } = await admin.from("drivers").select("id").eq("org_id", orgId).eq("id", driverId).maybeSingle();
  if (!driver) return { status: 404, code: "not_found", message: "That applicant is not in this organization." };
  const invitation = await liveInvitation(admin, orgId, driverId);
  if (!invitation) {
    return { status: 409, code: "needs_invitation", message: "Add them as an applicant first, then record the videos." };
  }
  // The name the drawer will show beside the tick. A member with no profile name is named by their email —
  // never left blank, which the column's CHECK would refuse with a 500.
  const name = (await displayNameFor(admin, actor.userId, orgId, actor.role))?.trim() || actor.email || "Office user";
  const { data, error } = await admin
    .from("orientation_video_attestations")
    .insert({
      org_id: orgId,
      driver_id: driverId,
      invitation_id: invitation.id,
      video_ids: [...new Set(videoIds)],
      signer_name: name.slice(0, 200),
      recorded_by: actor.userId,
    })
    .select("attested_at")
    .single();
  if (error || !data) {
    return error?.code === "OV024" || error?.code === "22P02"
      ? { status: 409, code: "list_changed", message: "The video list changed. Reload and choose again." }
      : { status: 500, code: "write_failed", message: "Could not record that. Try again." };
  }
  return { attestedAt: (data as { attested_at: string }).attested_at };
}
