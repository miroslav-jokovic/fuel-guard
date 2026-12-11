import type { SupabaseClient } from "@supabase/supabase-js";
import { normaliseUsPhone, trainingLinkPath, trainingLinkText } from "@silvicom/shared";
import type { Env } from "../../env.js";

/**
 * The driver-operations texting line as training sees it, and the few pieces both the office's Send
 * (`assignments.ts`) and the held-text drain (`heldTexts.ts`) need. Split out of assignments.ts so the drain
 * reads the SAME link, carrier name and line call as Send, never a copy of them.
 */

/** Everybody but applicants, on the driver-operations number: messaging's `driverLineTexter` (D-TR19), handed in by app.ts. */
export interface DriverLineTexter {
  available(env: Env): boolean;
  state(admin: SupabaseClient, orgId: string, phone: string): Promise<"agreed" | "stopped" | "none">;
  /** Records the office's word that the number agreed — and, for a roster driver, the driver's texts grant (`driverId`, null = a phone-number recipient). */
  agree(admin: SupabaseClient, orgId: string, phone: string, actorId: string, now: Date, driverId: string | null): Promise<"agreed" | "stopped" | "none">;
  send(admin: SupabaseClient, env: Env, orgId: string, phone: string, body: string, now: Date): Promise<LineAnswer>;
}

/**
 * The line's answer. `opensAt` comes only with a quiet-hours refusal: when texting opens for the zones the line
 * refused on (`driverLine.ts` lineGates), so a held text waits for exactly the minute the line would say yes.
 */
export interface LineAnswer {
  ok: boolean;
  detail: string | null;
  opensAt?: string;
}

/** What the drain needs of the line: it never records an agreement, only reads and sends. */
export type DriverLineSender = Pick<DriverLineTexter, "available" | "state" | "send">;

/**
 * Text a link on the driver-operations number, recording the office's word first when it was given.
 * `null` = this path does not apply (texting not set up, no usable number, never agreed): fall through to email/copy.
 */
export async function textOnDriverLine(
  admin: SupabaseClient,
  env: Env,
  line: DriverLineSender & Partial<Pick<DriverLineTexter, "agree">>,
  orgId: string,
  rawPhone: string | null,
  agreedBy: string | null,
  carrier: string,
  link: string,
  driverId: string | null,
  now: Date = new Date(),
): Promise<LineAnswer | null> {
  const phone = normaliseUsPhone(rawPhone);
  if (!phone || !line.available(env)) return null;
  const state = agreedBy && line.agree ? await line.agree(admin, orgId, phone, agreedBy, now, driverId) : await line.state(admin, orgId, phone);
  if (state === "none") return null;
  if (state === "stopped") return { ok: false, detail: "They replied STOP to our texts, so this was not texted." };
  return line.send(admin, env, orgId, phone, trainingLinkText(carrier, link), now);
}

export async function carrierName(admin: SupabaseClient, orgId: string): Promise<string> {
  const { data } = await admin.from("organizations").select("name").eq("id", orgId).maybeSingle();
  return ((data as { name: string } | null)?.name ?? "Your carrier").trim();
}

export const linkOf = (env: Env, token: string) => `${env.WEB_APP_URL.replace(/\/+$/, "")}${trainingLinkPath(token)}`;
