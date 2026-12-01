/**
 * The office training API as the loaders use it: sign-in with the emailed code, the calls, uploads, and
 * the one-conversion-at-a-time wait. Shared by `scripts/training-load.mjs` (the safety films) and
 * `scripts/training-load-pack.mjs` (the Samsara Driver course packs), so both get the same refusals,
 * the same audit rows and the same safeguards. Everything here was in training-load.mjs until the second
 * loader needed it (2026-12-01); the WHY comments moved with it.
 */
import { execFileSync } from "node:child_process";
import { stdin, stdout } from "node:process";

/**
 * Where each target lives, read from the repository variables CI builds staging with (public values:
 * the staging web bundle carries all three), so a moved host or rotated key is not restated here.
 */
const ghVar = (name) => execFileSync("gh", ["variable", "get", name], { encoding: "utf8" }).trim();
const TARGETS = {
  staging: () => ({ ref: "dssmxlddtyimrwwuqwqq", api: ghVar("STAGING_API_URL"), supabase: ghVar("STAGING_VITE_SUPABASE_URL"), anonKey: ghVar("STAGING_VITE_SUPABASE_ANON_KEY") }),
  production: () => ({ ref: "nsjszqnfppczbnligxll", api: ghVar("PRODUCTION_VITE_API_URL"), supabase: ghVar("PRODUCTION_VITE_SUPABASE_URL"), anonKey: ghVar("PRODUCTION_VITE_SUPABASE_ANON_KEY") }),
};
export const TARGET_NAMES = Object.keys(TARGETS);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Ask on the terminal with typing hidden; the answer never reaches the screen, history or a file. */
export function askHidden(prompt) {
  if (!stdin.isTTY) {
    console.error(`"${prompt.trim()}" needs a Terminal, where typing is hidden: run this there, not in a chat or a pipe.`);
    process.exit(2);
  }
  return new Promise((resolve) => {
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    let typed = "";
    const onData = (buf) => {
      for (const ch of buf.toString("utf8")) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          resolve(typed);
          return;
        }
        if (ch === "\u0003") process.exit(130);
        typed = ch === "\u007f" ? typed.slice(0, -1) : typed + ch;
      }
    };
    stdin.on("data", onData);
  });
}

/** The target's addresses, refused when they do not name the expected project. Exits on a bad name. */
export function resolveTarget(targetName) {
  const targetOf = TARGETS[targetName];
  if (!targetOf) {
    console.error(`--target must be one of: ${TARGET_NAMES.join(", ")}.`);
    process.exit(2);
  }
  const target = targetOf();
  // The variables are the source of each address; the project ref pins which database they may name.
  if (!target.supabase.includes(target.ref)) {
    console.error(`Refusing: ${target.supabase} is not the ${targetName} project (${target.ref}).`);
    process.exit(2);
  }
  return target;
}

/**
 * One device name for every run (0620's device key, `DEVICE_KEY_HEADER`), and a sign-out at the end:
 * each password sign-in is a new session, and a member holds at most `DEVICE_LIMIT` (3) devices, so a
 * loader that left its sessions behind locked its own login out after three runs (measured 2026-11-27,
 * `403 device_limit`). The same name is what the emailed code trusts for a week, so a second run inside
 * that week asks for no code.
 */
const DEVICE = { "x-silvicom-device": "training-loader-script" };

/**
 * Sign in and return the API client. Production never takes a password from the environment: it is typed
 * by the member it belongs to.
 */
export async function connect({ target, targetName, isProduction }) {
  const email = process.env.TRAINING_LOAD_EMAIL;
  if (!email) {
    console.error("Set TRAINING_LOAD_EMAIL (a member with Safety: manage).");
    process.exit(2);
  }
  const password = (!isProduction && process.env.TRAINING_LOAD_PASSWORD) || (await askHidden(`Password for ${email} on ${targetName}: `));

  const r = await fetch(`${target.supabase}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: target.anonKey, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error(`Sign-in refused (${r.status}): ${j.error_description ?? j.msg ?? "no token"}`);
  const token = j.access_token;

  /**
   * The second step is a 6-digit code EMAILED to the member, and a device that gave one is trusted for a
   * week (INSTALLED-APP-PLAN IA-S1 rev 2, migration 0662; `/api/me/second-factor`). Until the device gives
   * it, every other route answers 403 `second_factor_required`. This does what the sign-in page does: ask
   * whether this device owes its code, have one emailed, and send back what the member types.
   *
   * Revision 1 of the loader raised the session to Supabase's authenticator-app `aal2`; the owner replaced
   * authenticator apps with the emailed code on 2026-11-27, and an account that still had an old app
   * enrolled was asked for an app code no API reads any more (seen 2026-11-28, the first production load).
   */
  const second = async (path, method = "GET", body) => {
    const res = await fetch(`${target.api}/api/me/second-factor${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...DEVICE, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Two-step ${method} ${path || "/"} refused (${res.status}): ${out.error?.message ?? out.error?.code ?? "no answer"}`);
    return out;
  };
  const status = await second("");
  if (status.required && !status.satisfied) {
    await second("/code", "POST");
    const code = (await askHidden(`6-digit code emailed to ${status.email_hint ?? email}: `)).trim();
    await second("/verify", "POST", { code });
  }

  const signOut = () => fetch(`${target.supabase}/auth/v1/logout?scope=local`, { method: "POST", headers: { apikey: target.anonKey, authorization: `Bearer ${token}` } }).catch(() => {});

  async function apiOnce(path, init = {}) {
    const res = await fetch(`${target.api}/api/training${path}`, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${token}`, ...DEVICE, ...(init.body ? { "content-type": "application/json" } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    const text = await res.text();
    let out;
    try {
      out = JSON.parse(text);
    } catch {
      out = { raw: text.slice(0, 200) };
    }
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${res.status} ${out.error?.code ?? ""}: ${out.error?.message ?? out.raw ?? ""}`);
    return out;
  }

  /**
   * A merge redeploys staging in minutes, and while the API restarts it answers 502 (seen twice in one
   * hour, 2026-11-27). A read is simply asked again; a write is not, since it may have landed — the next
   * run's idempotent steps pick it up instead.
   */
  async function api(path, init = {}) {
    for (let i = 0; ; i++) {
      try {
        return await apiOnce(path, init);
      } catch (e) {
        const restarting = /→ 50[234]\b/.test(e.message) || e.cause?.code === "ECONNRESET";
        if ((init.method ?? "GET") !== "GET" || !restarting || i >= 12) throw e;
        await sleep(10_000);
      }
    }
  }
  return { api, signOut };
}

/**
 * The PUT to a signed storage URL, asked up to three times. A network-level failure arrives as a bare
 * "fetch failed" whose reason is in `cause` (seen 2026-11-28, the first production load: a 10.7 MB film,
 * no status at all), so the reason and the host are printed — never the URL, which carries the token.
 */
export async function putSigned(url, bytes, name, contentType) {
  for (let i = 1; ; i++) {
    try {
      return await fetch(url, { method: "PUT", headers: { "content-type": contentType }, body: bytes, signal: AbortSignal.timeout(10 * 60_000) });
    } catch (e) {
      const why = [e.cause?.code, e.cause?.message ?? e.message].filter(Boolean).join(" ");
      console.log(`  ${name}: upload to ${new URL(url).host} failed (${why})${i < 3 ? "; trying again" : ""}`);
      if (i >= 3) throw new Error(`${name} did not upload: ${why}`, { cause: e });
      await sleep(5_000 * i);
    }
  }
}

/** Catalogue reads and the idempotent course/lesson steps: a course or lesson already there is reused. */
export function catalogueOf(api) {
  const catalogue = async () => (await api("/catalogue")).courses;
  async function ensureCourse(course) {
    const live = (await catalogue()).find((c) => c.title === course.title && !c.retiredAt);
    if (live) return live.id;
    const { id } = await api("/courses", { method: "POST", body: course });
    console.log(`  course "${course.title}" created`);
    return id;
  }
  async function ensureLesson(courseId, title) {
    const c = (await catalogue()).find((x) => x.id === courseId);
    const live = c?.lessons.find((l) => l.title === title && !l.retiredAt);
    if (live) return live.id;
    const { id } = await api("/lessons", { method: "POST", body: { courseId, title } });
    console.log(`  film "${title}" created`);
    return id;
  }
  /**
   * A film's version to load: a prepared one if there is one, else the newest still in progress. Newest by
   * number, so a draft a failed upload left behind is never picked over the upload that replaced it.
   */
  async function versionOf(lessonId) {
    for (const c of await catalogue())
      for (const l of c.lessons)
        if (l.id === lessonId) {
          const live = l.versions.filter((v) => v.state !== "withdrawn" && v.state !== "failed").sort((x, y) => y.versionNo - x.versionNo);
          return live.find((v) => v.state === "ready" || v.state === "published") ?? live[0] ?? null;
        }
    return null;
  }
  return { catalogue, ensureCourse, ensureLesson, versionOf };
}

/**
 * Wait until every film has a prepared version (the 360/540/720p copies and the poster, `trainingTranscode`),
 * starting the queue ONE film at a time. `lessons` is `[{ label, lessonId }]`.
 *
 * ⚠ Staging only. `/uploaded` queues the film's job and kicks ONE drain in the API process, which claims
 * the OLDEST queued `training_transcode` row (`claim_next_job` orders by `created_at`). A row a deploy
 * interrupted goes back to the queue, and only the `general` lane's drain takes it from there, which
 * staging does not run (`infra/server/staging.env` RUN_SCHEDULERS=false; until 2026-11-27 Railway's
 * retired `uat` held it at a commit that predates training). Since #2691 a second `/uploaded` on a film
 * already queued kicks the drain again instead of answering 500, so this asks it for one waiting film,
 * waits for one more film to be prepared, and asks again: one conversion at a time, about 2–3 minutes on
 * staging's t4g.medium, fits between merges; five at once did not (2026-11-27: all six running were
 * interrupted by one deploy). A kick that a deploy interrupts shows as no progress for 6 minutes, and is
 * asked again. Production is unaffected (its worker holds `general`).
 */
export async function waitAllReady(api, versionOf, lessons) {
  const started = Date.now();
  let lastReady = -1;
  let kickedAt = 0;
  for (;;) {
    const states = await Promise.all(lessons.map(async ({ label, lessonId }) => ({ label, v: await versionOf(lessonId) })));
    const failed = states.filter((s) => !s.v);
    if (failed.length) throw new Error(`no live version for ${failed.map((s) => s.label).join(", ")} (failed?) — see the Videos tab`);
    const waiting = states.filter((s) => !["ready", "published"].includes(s.v.state));
    if (!waiting.length) return;
    const ready = states.length - waiting.length;
    const moved = ready !== lastReady;
    if (moved) console.log(`  prepared ${ready} of ${states.length}`);
    if (moved || Date.now() - kickedAt > 6 * 60_000) {
      await api(`/versions/${waiting[0].v.id}/uploaded`, { method: "POST" });
      if (!moved) console.log("  nothing prepared for 6 min (a deploy?); started the queue again");
      kickedAt = Date.now();
      lastReady = ready;
    }
    if (Date.now() - started > 60 * 60_000) throw new Error(`still preparing ${waiting.map((s) => s.label).join(", ")} after an hour — see the training_transcode rows in \`jobs\``);
    await sleep(15_000);
  }
}
