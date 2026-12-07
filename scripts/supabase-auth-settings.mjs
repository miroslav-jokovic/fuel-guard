#!/usr/bin/env node
/**
 * Puts a Supabase project's Auth settings where `supabase/auth-settings.json` says (Q-IA22, 2026-12-07).
 *
 *   node scripts/supabase-auth-settings.mjs check   say what differs; change nothing (a rehearsal)
 *   node scripts/supabase-auth-settings.mjs apply   PATCH only the fields that differ, then read them back
 *
 * Env: SUPABASE_ACCESS_TOKEN (the account token migrations use), SUPABASE_PROJECT_REF.
 *
 * ── WHY A RELEASE STEP, NOT THE DASHBOARD ─────────────────────────────────────────────────────────────────────
 * The product's rules lean on three settings that live in Supabase, outside the migrations: nobody signs themselves
 * up (every account is made by the API), passwords are 12+ (`PASSWORD_MIN_LENGTH`), and the idle sign-out — which
 * Q-IA22 moved from 12 hours to the week a sign-in lasts (`SESSION_IDLE_HOURS`, `TWO_STEP_DAYS`). On 2026-11-16 the
 * owner set them by hand on production only, and staging never got them; a sign-in rule that changed in code still
 * needed a person to remember a dashboard. Now the file is the one place, and a release cannot ship without it.
 *
 * ── WHAT IT NEVER DOES ────────────────────────────────────────────────────────────────────────────────────────
 * It never runs `supabase config push`, which would upload config.toml's LOCAL auth section (localhost URLs,
 * 6-character passwords) over the project's. It sends only the fields named in the file, and it prints only those
 * fields: the GET answer also carries SMTP and hook secrets, which never reach the log.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const mode = process.argv[2];
if (mode !== "check" && mode !== "apply") {
  console.error("usage: supabase-auth-settings.mjs check|apply");
  process.exit(2);
}
const token = process.env.SUPABASE_ACCESS_TOKEN;
const ref = process.env.SUPABASE_PROJECT_REF;
if (!token || !ref) {
  console.error("::error::SUPABASE_ACCESS_TOKEN and SUPABASE_PROJECT_REF are both needed.");
  process.exit(1);
}

const file = fileURLToPath(new URL("../supabase/auth-settings.json", import.meta.url));
const wanted = JSON.parse(readFileSync(file, "utf8")).settings;
const url = `https://api.supabase.com/v1/projects/${ref}/config/auth`;
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

async function call(method, body) {
  const res = await fetch(url, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  if (!res.ok) {
    // Supabase's error sentence names the field and the limit ("max 8760 hours", a plan that lacks the feature);
    // it carries no secret. Cut short in case it ever echoes more.
    throw new Error(`${method} config/auth answered ${res.status}: ${text.slice(0, 300)}`);
  }
  return JSON.parse(text);
}

const differing = (current) => Object.keys(wanted).filter((k) => current[k] !== wanted[k]);
const show = (current) => {
  for (const k of Object.keys(wanted)) {
    const same = current[k] === wanted[k];
    console.log(`  ${same ? "✓" : "✗"} ${k}: ${JSON.stringify(current[k])}${same ? "" : ` → ${JSON.stringify(wanted[k])}`}`);
  }
};

try {
  const before = await call("GET");
  show(before);
  const diff = differing(before);
  if (diff.length === 0) {
    console.log("Auth settings already as declared; nothing sent.");
    process.exit(0);
  }
  if (mode === "check") {
    console.log(`Would set: ${diff.join(", ")} (check only; nothing sent).`);
    process.exit(0);
  }
  await call("PATCH", Object.fromEntries(diff.map((k) => [k, wanted[k]])));
  const after = await call("GET");
  const still = differing(after);
  if (still.length > 0) {
    show(after);
    console.error(`::error::Supabase accepted the change but still reports ${still.join(", ")} differently.`);
    process.exit(1);
  }
  console.log(`✓ Set ${diff.join(", ")}.`);
} catch (e) {
  console.error(`::error::${e.message}`);
  process.exit(1);
}
