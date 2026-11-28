import type { Env } from "../env.js";

/**
 * Brevo's transactional blocklist: the addresses it will not deliver to (a hard bounce, a spam complaint, an
 * unsubscribe), and taking one of ours off it.
 *
 * ── WHY THIS EXISTS (2026-11-28) ─────────────────────────────────────────────────────────────────────────────
 * Brevo ANSWERS 201 TO A SEND ADDRESSED TO A BLOCKED ADDRESS AND THEN DROPS IT. `mailer.ts` therefore reports
 * success, and nothing on our side can tell. Measured: miki@silvicominc.com was blocked on 2026-10-05 by a
 * single hard bounce (the Proofpoint gateway refused one message), and every mail to it from then on —
 * release notices, fuel alerts, the qualification digest — shows `blocked` in Brevo's event log. Nobody
 * noticed for seven weeks because none of that mail was needed to do anything. The emailed sign-in code
 * (Q-IA20, 0662) changed that: on its first production morning the owner could not sign in.
 *
 * One bounce is not evidence an address is dead. An office member's sign-in address is one we know is real —
 * they signed in with it — so for those addresses the block is taken off (`memberMailUnblock.ts` every hour,
 * and `twoStep.ts` before every code), and each removal is audited with Brevo's reason, so an address that
 * keeps bouncing shows up as a run of audit rows rather than as silence.
 *
 * Only Brevo is read. Resend keeps a suppression list too, but has no endpoint to remove an address from it,
 * and production sends through Brevo (`brevo-sender-domain-and-dkim-selectors`); with any other provider the
 * answer is "unknown" and the caller sends as before.
 */
export interface BlockedAddress {
  email: string;
  /** Brevo's reason code: `hardBounce`, `contactFlaggedAsSpam`, `unsubscribedViaEmail`, … */
  reason: string;
  blockedAt: string | null;
}

const BREVO = "https://api.brevo.com/v3/smtp/blockedContacts";
const PAGE = 100; // Brevo's maximum page size for this endpoint
const MAX_PAGES = 50; // 5,000 entries: far past any list this account will hold; a bound, not an expectation

const brevoKey = (env: Env): string | null => (env.MAIL_PROVIDER === "brevo" && env.BREVO_API_KEY ? env.BREVO_API_KEY : null);

/** Every blocked address, lower-cased, or null when it cannot be known (another provider, or Brevo did not answer). */
export async function listBlockedAddresses(env: Env): Promise<BlockedAddress[] | null> {
  const key = brevoKey(env);
  if (!key) return null;
  const out: BlockedAddress[] = [];
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await fetch(`${BREVO}?limit=${PAGE}&offset=${page * PAGE}`, {
        headers: { "api-key": key, accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) {
        console.error(`[mail-blocklist] brevo ${r.status} listing blocked contacts`);
        return null;
      }
      const body = (await r.json()) as { contacts?: Array<{ email?: string; reason?: { code?: string }; blockedAt?: string }> };
      const rows = body.contacts ?? [];
      for (const c of rows) {
        if (c.email) out.push({ email: c.email.toLowerCase(), reason: c.reason?.code ?? "unknown", blockedAt: c.blockedAt ?? null });
      }
      if (rows.length < PAGE) return out;
    }
    return out;
  } catch (e) {
    console.error("[mail-blocklist] listing failed:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Take one address off the blocklist. True when Brevo confirmed it (204). */
export async function unblockAddress(env: Env, email: string): Promise<boolean> {
  const key = brevoKey(env);
  if (!key) return false;
  try {
    const r = await fetch(`${BREVO}/${encodeURIComponent(email)}`, {
      method: "DELETE",
      headers: { "api-key": key, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) console.error(`[mail-blocklist] brevo ${r.status} unblocking an address`);
    return r.ok;
  } catch (e) {
    console.error("[mail-blocklist] unblock failed:", e instanceof Error ? e.message : e);
    return false;
  }
}

/**
 * Before mail that must arrive: is this address blocked, and if so, take it off.
 * - `clear` — not on the list; `unknown` — the list could not be read (send anyway, as before this existed);
 * - `unblocked` — it was on the list and is not now; `blocked` — it is on the list and Brevo would not remove it.
 */
export type MailBlockCheck =
  | { state: "clear" | "unknown" }
  | { state: "unblocked" | "blocked"; was: BlockedAddress };

export async function clearMailBlock(env: Env, email: string): Promise<MailBlockCheck> {
  const list = await listBlockedAddresses(env);
  if (!list) return { state: "unknown" };
  const was = list.find((b) => b.email === email.toLowerCase());
  if (!was) return { state: "clear" };
  return { state: (await unblockAddress(env, was.email)) ? "unblocked" : "blocked", was };
}
