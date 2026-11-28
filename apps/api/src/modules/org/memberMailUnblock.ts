import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../env.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { listBlockedAddresses, unblockAddress } from "../../lib/mailBlocklist.js";
import { writeAudit } from "../../lib/audit.js";
import { listOfficeMembers } from "./memberLookup.js";

/**
 * Keep every office member's address off the mail provider's blocklist (owner, 2026-11-28: "all addresses we have
 * on the list should never have this issue").
 *
 * Why, and why it is safe to undo a block, is in `lib/mailBlocklist.ts`: one Proofpoint bounce on 2026-10-05 put the
 * owner's own address on Brevo's list, and seven weeks of mail to it vanished without a trace on our side. The sign-in
 * code clears its own address before sending (`twoStep.ts`); this covers everything else an office member is sent —
 * alerts, digests, release notices — so a block lasts at most an hour instead of until somebody notices.
 *
 * WHO: `listOfficeMembers` — the Users page's directory without drivers (whose app login is a credential, not a
 * mailbox) and without suspended members. An address on the list that belongs to no such member (a typo'd recipient,
 * a former employee) is left exactly as Brevo has it: for those the block is doing its job.
 *
 * Each removal is one audit row in the member's org, `mail.address_unblocked`, with Brevo's reason and date. An
 * address that really is dead comes back on the list after its next bounce, and the rows show it hour after hour.
 */
const INTERVAL_MS = 60 * 60 * 1000;

export async function unblockMemberAddresses(admin: SupabaseClient, env: Env): Promise<number> {
  const blocked = await listBlockedAddresses(env);
  if (!blocked || blocked.length === 0) return 0; // the common case: one provider call, no database read
  const byEmail = new Map(blocked.map((b) => [b.email, b]));

  const { data: orgs, error } = await admin.from("organizations").select("id");
  if (error) throw new Error(error.message);
  let removed = 0;
  for (const { id: orgId } of (orgs ?? []) as { id: string }[]) {
    for (const m of await listOfficeMembers(admin, orgId)) {
      const was = m.email ? byEmail.get(m.email.toLowerCase()) : undefined;
      if (!was) continue;
      byEmail.delete(was.email); // a person in two companies is one address: remove it once
      if (!(await unblockAddress(env, was.email))) continue;
      removed++;
      await writeAudit(admin, {
        orgId,
        actorId: null,
        action: "mail.address_unblocked",
        entity: "users",
        entityId: m.userId,
        meta: { via: "hourly_sweep", reason: was.reason, blockedAt: was.blockedAt },
      });
    }
  }
  return removed;
}

export function startMemberMailUnblockScheduler(env: Env): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  if (env.MAIL_PROVIDER !== "brevo" || !env.BREVO_API_KEY) return; // nothing to read: see mailBlocklist.ts

  let inFlight = false;
  const run = async (): Promise<void> => {
    if (inFlight) return;
    inFlight = true;
    try {
      const removed = await unblockMemberAddresses(getSupabaseAdmin(env), env);
      if (removed > 0) console.warn(`[mail-blocklist] took ${removed} office member address(es) off the provider's blocklist`);
    } catch (e) {
      console.error("[mail-blocklist] sweep failed:", e instanceof Error ? e.message : e);
    } finally {
      inFlight = false;
    }
  };
  const timer = setInterval(() => void run(), INTERVAL_MS);
  timer.unref?.();
  void run();
}
