import { z } from "zod";
import { defineAction } from "./capabilities/action.js";
import { recordId } from "./recordId.js";

/**
 * Samsara driver-app messages — the orchestrator's first driver channel (OPERATIONS-ORCHESTRATOR-PLAN
 * D-ORC18, ORC-M2): the `samsara.message_driver` action, the shape of `GET /v1/fleet/messages`, and the
 * pure reconcile that ties a message we sent to the one Samsara lists (D-ORC15).
 *
 * ── Why a reconcile at all ───────────────────────────────────────────────────────────────────────
 * `POST /v1/fleet/messages` returns NO message id, and Samsara has no messages webhook (plan §3). So the
 * only way to know a send landed, and later that the driver read it, is to find it again in the GET list
 * by what we know: the driver, the exact text, and when we sent it. A send we cannot find within ten
 * minutes is `unverified` — shown to a person, NEVER re-sent automatically: a duplicate instruction to a
 * driver is the harm the idempotency key exists to prevent (D-ORC15, EFS's "Unverified" outcome).
 *
 * Browser-safe: Zod and plain functions. The HTTP call lives in `apps/api/src/modules/samsara/actions/`.
 */

/** Samsara's limit for one message (developers.samsara.com, driver-dispatch-messaging). */
export const SAMSARA_MESSAGE_TEXT_MAX = 2_500;
/** A listed message matches our send when its sentAtMs is within this of our send time (D-ORC15). */
export const SAMSARA_RECONCILE_WINDOW_MS = 60_000;
/** A send not found in the list after this long is `unverified` (D-ORC15). */
export const SAMSARA_UNVERIFIED_AFTER_MS = 10 * 60_000;

export const samsaraMessageDriverInput = z.object({
  /** Our driver id; the action resolves Samsara's id from `drivers.samsara_driver_id`, org-scoped. */
  driverId: recordId(),
  text: z.string().trim().min(1).max(SAMSARA_MESSAGE_TEXT_MAX),
});
export type SamsaraMessageDriverInput = z.infer<typeof samsaraMessageDriverInput>;

/**
 * Risk `reversible`, approval `user_confirm`. A message cannot be unsent, but it moves no money and
 * changes no record: a wrong one is corrected by the next message, which is what "reversible" means in
 * D-ORC13's four classes. Classing it `irreversible` would pin the idling playbook in `confirm` forever
 * (`modeCeilingForRisk`), which D-ORC21's pilot (ORC-P2: confirm → act) rules out. The duplicate-message
 * harm is handled where it arises: the key is claimed before the POST and a replay never re-sends.
 */
export const samsaraMessageDriverAction = defineAction({
  key: "samsara.message_driver",
  module: "samsara",
  target: "samsara.driver",
  intent: "message_driver",
  input: samsaraMessageDriverInput,
  risk: "reversible",
  approval: "user_confirm",
  idempotency: "required",
  timeoutMs: 30_000,
  auditAction: "samsara.message_driver",
  sectionRequired: "safety",
});

export const samsaraActions = () => [samsaraMessageDriverAction];

// ─── GET /v1/fleet/messages ─────────────────────────────────────────────────────────────────────

/**
 * One listed message, as measured on production 2026-12-02 (61 in 24 h): `{ driverId: number, text,
 * sentAtMs: number, sender: { type: "dispatch" | "driver", name }, isRead: boolean }`. `isRead` means read
 * by the OTHER side — the driver for a dispatch message, the office for a driver's.
 */
export const samsaraListedMessageSchema = z.object({
  driverId: z.union([z.number().int(), z.string().regex(/^\d+$/)]).transform(String),
  text: z.string(),
  sentAtMs: z.number().int().nonnegative(),
  sender: z.object({ type: z.string(), name: z.string().nullish() }),
  isRead: z.boolean().default(false),
});
export type SamsaraListedMessage = z.output<typeof samsaraListedMessageSchema>;

/** Parses a page, dropping (and counting) items that do not match the documented shape. */
export function parseSamsaraMessages(body: unknown): { messages: SamsaraListedMessage[]; refused: number } {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) return { messages: [], refused: 0 };
  const messages: SamsaraListedMessage[] = [];
  let refused = 0;
  for (const item of data) {
    const p = samsaraListedMessageSchema.safeParse(item);
    if (p.success) messages.push(p.data);
    else refused += 1;
  }
  return { messages, refused };
}

/** Samsara may trim or re-encode line endings; the comparison must not depend on either. */
export const normalizeSamsaraText = (t: string): string => t.replace(/\r\n?/g, "\n").trim();

// ─── Reconcile (D-ORC15) ────────────────────────────────────────────────────────────────────────

export interface PendingSamsaraSend {
  communicationId: string;
  samsaraDriverId: string;
  text: string;
  sentAtMs: number;
}

export interface SamsaraReconcile {
  matched: Array<{ communicationId: string; message: SamsaraListedMessage }>;
  /** Sent more than SAMSARA_UNVERIFIED_AFTER_MS ago and still not listed. Never re-sent. */
  unverified: string[];
  /** Still inside the window; try again next poll. */
  waiting: string[];
}

/**
 * Matches each of our pending sends to at most one listed `dispatch` message with the same driver and
 * text, within ±SAMSARA_RECONCILE_WINDOW_MS; each listed message is used once. Two identical texts to one
 * driver a few seconds apart pair by time order (nearest first), so neither steals the other's match.
 */
export function reconcileSamsaraSends(
  pending: readonly PendingSamsaraSend[],
  listed: readonly SamsaraListedMessage[],
  nowMs: number,
): SamsaraReconcile {
  const out: SamsaraReconcile = { matched: [], unverified: [], waiting: [] };
  const used = new Set<number>();
  const order = [...pending].sort((a, b) => a.sentAtMs - b.sentAtMs);
  for (const p of order) {
    const want = normalizeSamsaraText(p.text);
    let best = -1;
    let bestGap = Infinity;
    listed.forEach((m, i) => {
      if (used.has(i) || m.sender.type !== "dispatch" || m.driverId !== p.samsaraDriverId) return;
      const gap = Math.abs(m.sentAtMs - p.sentAtMs);
      if (gap <= SAMSARA_RECONCILE_WINDOW_MS && gap < bestGap && normalizeSamsaraText(m.text) === want) {
        best = i;
        bestGap = gap;
      }
    });
    if (best >= 0) {
      used.add(best);
      out.matched.push({ communicationId: p.communicationId, message: listed[best]! });
    } else if (nowMs - p.sentAtMs > SAMSARA_UNVERIFIED_AFTER_MS) {
      out.unverified.push(p.communicationId);
    } else {
      out.waiting.push(p.communicationId);
    }
  }
  return out;
}

/** Ledger dedup key for a listed message we did not send ourselves (a dashboard message or a reply). */
export const samsaraListedDedupKey = (m: SamsaraListedMessage): string =>
  `samsara:${m.driverId}:${m.sentAtMs}:${m.sender.type === "driver" ? "in" : "out"}`;
