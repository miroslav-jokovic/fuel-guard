import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Which API token the current request runs under (INTEGRATION-API-PLAN D-API7).
 *
 * `writeAudit` has 100+ call sites, and every audit row a token causes must name the token
 * (`meta.api_key_id`) so "what did this system do on Tuesday" is one query. Threading an argument
 * through each call site would be a hundred edits that a new call site silently skips. So the token
 * branch of `requireAuth` runs the rest of the request inside this store, and `writeAudit` reads it
 * — one writer, one reader, and a new call site is covered without knowing.
 *
 * Work a request starts and leaves running (a queued job, a fire-and-forget) inherits the store, and
 * that is correct: the token caused it.
 */
const store = new AsyncLocalStorage<{ apiKeyId: string }>();

export function runWithApiKey<T>(apiKeyId: string, fn: () => T): T {
  return store.run({ apiKeyId }, fn);
}

export function currentApiKeyId(): string | null {
  return store.getStore()?.apiKeyId ?? null;
}
