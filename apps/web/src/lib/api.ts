import { DEVICE_LIMIT_REACHED, SECOND_FACTOR_REQUIRED } from "@silvicom/shared";
import { supabase } from "./supabase";
import { clearStepUp, stepUpHeader } from "./stepUp";
import { deviceHeader } from "./deviceKey";

// Same-origin by default (single-service deploy): paths already include `/api`, so "" → "/api/…".
// Set VITE_API_URL only when the API lives on a different origin (split-service deploy).
const API_URL = import.meta.env.VITE_API_URL ?? "";

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: { code: string; message: string };
  /**
   * The FULL parsed error body, when the call failed.
   *
   * Several API refusals carry fields alongside `error` that the caller has to act on rather than
   * merely display: a 409 `card_state_changed` carries `currentVersion` and the fresh card, a 403
   * `step_up_required` carries `maxAgeSec`. Returning only `error` threw those away and left the
   * caller re-deriving them from a sentence. Present only on failure; `data` already carries the
   * success body.
   */
  detail?: Record<string, unknown>;
}

/**
 * Fetch a binary response — a PDF — and hand back an object URL the browser can open.
 *
 * `window.open()` on an API path cannot work: these routes sit behind `requireAuth` and a plain
 * navigation carries no Authorization header, so it would 401. The alternative shape in this repo is
 * an endpoint that returns a SIGNED STORAGE URL (`statementSourceUrl`, the DQ export download), which
 * is right when the bytes are already an object in a bucket — and is not available for a document
 * rendered on demand and deliberately never stored, like the inspection DRAFT preview.
 *
 * The caller owns the returned URL and must `URL.revokeObjectURL` it when done.
 *
 * ── IT TAKES A BODY, BECAUSE ONE DOCUMENT IS NOT ADDRESSABLE BY URL ───────────────────────────
 * Every caller until I10 asked for a document a path identifies — one inspection's report. A label
 * sheet is not that: it is up to 240 chosen things plus a stock, a start position and a nudge, which
 * is a request body and would be an unusable query string. So `init` widens this to any method, and
 * `body` is serialised HERE for the same reason `apiFetch` serialises its own — a caller that passed
 * an already-stringified body would send a double-encoded one, which express rejects as a generic
 * 500 with the request never reaching its handler. That has shipped twice in this repo.
 */
export async function fetchObjectUrl(
  path: string,
  init: { method?: string; body?: object } = {},
): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? "GET",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...deviceHeader(),
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  if (!res.ok) {
    // The body is JSON on failure and a PDF on success, so the message only exists on this branch.
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(body?.error?.message ?? `Could not open the document (${res.status})`);
  }
  return URL.createObjectURL(await res.blob());
}

/** `requireAuth`'s answer to a signed token whose membership changed since it was minted (SP7). */
export const ACCESS_CHANGED = "access_changed";

let accessChangeInFlight: Promise<void> | null = null;

/**
 * The API refused a genuine token because the membership it names is gone, re-roled or suspended
 * (SP7, Q-SET6 (a) — `apps/api/src/middleware/membershipCurrent.ts`). The token cannot be repaired
 * in place; only a new one can say what this person may do now.
 *
 * So try a refresh first. When the admin removed, demoted or suspended them, the API also ended
 * their sessions, the refresh FAILS, and they are signed out and sent to the login page — the
 * "removal is immediate" the Users page promises. When it succeeds (the rare case where the sessions
 * outlived the change), the new token carries the new claims, and the session store's
 * `onAuthStateChange` listener adopts it and re-fetches `/api/me` exactly as it does on sign-in — that
 * listener IS the store's re-initialisation, so nothing here has to reach into the store (which would
 * also be a circular import: the store calls `apiFetch`).
 *
 * The sign-out is a full navigation, not a router push, on purpose: the query cache still holds data
 * fetched under the access they no longer have, and a page load is the one reset that cannot miss a
 * cache, a store or the in-memory step-up token (cleared first anyway — audit P0-4).
 *
 * ⚠ Once per burst. A page fires several queries at once and every one of them gets this 401; without
 * the shared promise each would rotate the refresh token in parallel, and all but the first would fail
 * on a token the first had just spent — signing out somebody whose refresh had succeeded.
 *
 * The caller still receives the original 401: the request it made was refused, whatever happens next.
 */
async function onAccessChanged(): Promise<void> {
  accessChangeInFlight ??= (async () => {
    try {
      const { data, error } = await supabase.auth.refreshSession();
      if (error || !data.session) {
        clearStepUp();
        try {
          // `local`: the server already ended the sessions; a round trip would only be refused.
          await supabase.auth.signOut({ scope: "local" });
        } catch {
          /* the stored tokens are what matter, and the page load below discards them either way */
        }
        window.location.assign("/login");
      }
    } finally {
      accessChangeInFlight = null;
    }
  })();
  return accessChangeInFlight;
}

/**
 * The API refused a genuine token because this sign-in owes its emailed code (INSTALLED-APP-PLAN IA-S1,
 * `requireAuth`'s 403). The session is GOOD and is kept — the same one is let in once the code is entered — so
 * this only takes the person to the page that asks for it. The router guard normally gets there first; this is
 * for a page that was already open when the refusal came. Since 0732 (Q-IA22) the week no longer ends in this
 * refusal: the API ENDS the session at the week, which arrives as `access_changed` above and lands on the sign-in
 * page. A full navigation, once: the open page can do nothing until the code is given.
 */
let secondStepAsked = false;
function onSecondStepRequired(): void {
  if (secondStepAsked || window.location.pathname === "/two-step") return;
  secondStepAsked = true;
  window.location.assign("/two-step");
}

/**
 * The API refused this device as a FOURTH (INSTALLED-APP-PLAN IA-S6, Q-IA14 (b): 403 `device_limit`). The
 * session is good and is kept — it is the one the person signs another device out with — so this takes them to
 * the page that lists their devices. Once, as above, and never from that page itself, whose own two calls the
 * API lets through.
 */
let deviceLimitShown = false;
function onDeviceLimit(): void {
  if (deviceLimitShown || window.location.pathname === "/too-many-devices") return;
  deviceLimitShown = true;
  window.location.assign("/too-many-devices");
}

/** Call the Silvicom 360 API with the current Supabase access token as a Bearer credential. */
export async function apiFetch<T = unknown>(
  path: string,
  options: {
    method?: string;
    /**
     * The body as an OBJECT — this function serialises it. Typed `object` rather than `unknown`
     * because `unknown` accepted an already-stringified body, and a double-encoded body is not a
     * type error, it is a 500: `express.json()` runs in strict mode, rejects a top-level JSON
     * string, and the resulting body-parser error surfaces as "Unexpected server error" with the
     * request never reaching its handler. That shipped twice — the annual-inspection delete
     * (2026-09-01) and `useDispositions` before it — and neither was visible to typecheck while
     * this said `unknown`.
     */
    body?: object | null;
    /**
     * Extra request headers. Used for `Idempotency-Key` on card-control writes, where a replayed
     * request must be recognised as the same one rather than performed twice.
     */
    headers?: Record<string, string>;
    /**
     * Ask for Server-Sent Events and hand each decoded chunk to this as it arrives (F21 Step 2d, Ask
     * AI). Only a 2xx `text/event-stream` answer is streamed; a refusal is JSON and comes back as
     * usual, and so does the JSON answer of an API that does not stream yet. The result of a stream
     * carries no `data`: the caller has read it.
     */
    stream?: (chunk: string) => void;
  } = {},
): Promise<ApiResult<T>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;

  const res = await fetch(`${API_URL}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...deviceHeader(),
      // A held, unexpired step-up token rides on EVERY request (audit P0-4). Harmless where it is
      // not required; the one proof of a recently-typed password where it is. Explicit per-call
      // headers still win, so a caller can override.
      ...stepUpHeader(),
      ...(options.stream ? { Accept: "text/event-stream" } : {}),
      ...(options.headers ?? {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (options.stream && res.ok && res.body && (res.headers.get("content-type") ?? "").startsWith("text/event-stream")) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      options.stream(decoder.decode(value, { stream: true }));
    }
    return { ok: true, status: res.status };
  }

  let payload: unknown = undefined;
  try {
    payload = await res.json();
  } catch {
    // empty body
  }

  if (!res.ok) {
    const err = (payload as { error?: { code: string; message: string } })?.error;
    if (res.status === 401 && err?.code === ACCESS_CHANGED) await onAccessChanged();
    if (res.status === 403 && err?.code === SECOND_FACTOR_REQUIRED) onSecondStepRequired();
    if (res.status === 403 && err?.code === DEVICE_LIMIT_REACHED) onDeviceLimit();
    return {
      ok: false,
      status: res.status,
      error: err ?? { code: "error", message: res.statusText },
      detail: (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>,
    };
  }
  return { ok: true, status: res.status, data: payload as T };
}

/**
 * Download a file the API generates, as the signed-in user.
 *
 * `apiFetch` cannot do this: it parses every response as JSON, which turns a PDF into a thrown parse
 * error. And a plain `<a href>` cannot either, because these routes are behind `requireAuth` and a
 * browser navigation carries no Authorization header — the download would 401, or worse, hand back a
 * login page saved under a .pdf name.
 *
 * So the bytes are fetched with the same headers every other call uses, and handed to the browser as a
 * blob. Errors come back as JSON from the API, so a failure is reported with the server's own message
 * rather than as a corrupt file the reader discovers on opening.
 */
export async function apiDownload(path: string, filename: string): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const res = await fetch(`${API_URL}${path}`, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...deviceHeader(),
      ...stepUpHeader(),
    },
  });
  if (!res.ok) {
    let message = res.statusText;
    let code: string | undefined;
    try {
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      message = body?.error?.message ?? message;
      code = body?.error?.code;
    } catch {
      // a non-JSON error body; the status text is what we have
    }
    // The API's `code` travels with the Error (SP9): a download behind `requireFreshAuth` must reach
    // `holdForStepUp` as `step_up_required`, not as a bare sentence the page can only toast. Callers
    // that read `.message` see exactly what they did before.
    throw Object.assign(new Error(message), code ? { code } : {});
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
