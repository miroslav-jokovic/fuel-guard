// src/orchestration/ — the drain of training texts held for texting hours (0769; owner 2026-12-10).
// Composed here because it joins two owners: the held rows are training's, the driver line is messaging's,
// and training may not import messaging (lint:boundaries) — app.ts hands the same line to the office's Send.
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { driverLineTexter } from "../modules/messaging/index.js";
import { drainHeldTrainingTexts } from "../modules/training/index.js";
import { driverLineZones } from "./driverLineZones.js";

/**
 * Every two minutes. Held texts wait for a quarter hour (`nextSmsWindow`), so a text held for 1:00 pm goes by
 * 1:02 — the lateness the person can see. The driver line's gates (STOP, consent, hours at the truck) are asked
 * again at that moment, inside `drainHeldTrainingTexts`; nothing here decides whether a text may go.
 *
 * One process fleet-wide (the `general` lane's lease, `docs/WORKER-DEPLOYMENT.md`); the drain's claim refuses to
 * text a row twice even if that broke.
 */
const DRAIN_INTERVAL_MS = 2 * 60_000;

export function startTrainingHeldTextsScheduler(env: Env): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  const line = driverLineTexter(driverLineZones);
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const r = await drainHeldTrainingTexts(getSupabaseAdmin(env), env, line, new Date());
      if (r.sent + r.refused + r.cancelled + r.waiting > 0) {
        console.log(`[training-held-texts] ${r.sent} sent, ${r.refused} refused, ${r.cancelled} cancelled, ${r.waiting} waiting again`);
      }
    } catch (e) {
      console.error("[training-held-texts] drain failed:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setInterval(run, DRAIN_INTERVAL_MS);
  console.log("[training-held-texts] training held-text drain scheduler enabled");
}
