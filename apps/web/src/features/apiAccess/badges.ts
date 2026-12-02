import type { DqBadge } from "@/lib/badges";

/**
 * An API token's state (`tokenStatus` in apiKeysContract.ts) → badge (INTEGRATION-API-PLAN D-API20). Tones and
 * base classes are `lib/badges.ts`'s; only the words are this feature's (that file is at its size budget).
 * "Ending" is a Replace's old token inside its grace period: still working, stopping on a set date.
 */
export function apiTokenBadge(status: string): DqBadge {
  switch (status) {
    case "active":
      return { label: "Active", tone: "success" };
    case "ending":
      return { label: "Ending", tone: "warning" };
    case "expired":
      return { label: "Expired", tone: "danger" };
    case "revoked":
      return { label: "Revoked", tone: "neutral" };
    default:
      return { label: "Owner gone", tone: "danger" };
  }
}

/** An API access request's state → badge (D-API19). Pending is the admin's to act on. */
export function apiRequestBadge(status: string): DqBadge {
  switch (status) {
    case "pending":
      return { label: "Waiting for approval", tone: "info" };
    case "approved":
      return { label: "Approved", tone: "success" };
    case "declined":
      return { label: "Declined", tone: "danger" };
    default:
      return { label: "Withdrawn", tone: "neutral" };
  }
}
