import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import type { Env } from "../../env.js";
import { deployEnvironmentName } from "../../lib/deployEnvironment.js";
import { storageBackupConfigured } from "./storageBackupS3.js";
import { FRESH_MS, type StorageBackupState } from "./storageBackupHealth.js";

/**
 * Is there a recent copy of the database outside Supabase? (PLATFORM-HARDENING-PROGRAM-PLAN PH-02,
 * D-PH3.) Published on `GET /api/version` as `dbBackup` and folded into `ok`, beside `storageBackup`,
 * whose states and freshness window it shares, so one alarm rule reads both.
 *
 * The backup is not run by this process: the production SERVER runs `pg_dump` nightly
 * (infra/server/db-backup.sh) and writes, beside each archive, a manifest whose KEY carries the outcome:
 * `db/<env>/<day>.ok.json` or `db/<env>/<day>.failed.json` — on failure too, so a failed night is
 * `failing`, never "no run yet". This file only LISTS keys; the time of a run is the object's
 * LastModified. It never reads an object: the storage backup's S3 user is put-only (list + write, no
 * GetObject — measured 2026-11-29), on purpose, so the key this server holds cannot download a dump of
 * the database. The first version read the manifest's body, was refused, and production read
 * `unknown` on the backup's first night.
 *
 *  · `off`      — the bucket is not configured, or this process has no deployment name (a laptop).
 *  · `pending`  — no manifest of this shape for this environment yet: before the first night.
 *  · `ok`       — the newest successful manifest was written within FRESH_MS (36 h).
 *  · `failing`  — nothing successful within FRESH_MS, and the newest manifest says `failed`.
 *  · `stale`    — nothing successful within FRESH_MS, and the newest manifest is an old success:
 *                 the nightly runs stopped (timer gone, server off, run killed before its manifest).
 *  · `unknown`  — S3 could not be listed. Never healthy: "I could not check" is not "all good".
 *
 * Public: a state and the last success's time. No bucket, key, size or error text.
 */
export interface DbBackupHealth {
  state: StorageBackupState;
  lastSucceededAt: string | null;
}

export interface DbBackupManifest {
  status: string;
  finished_at: string;
}

/** Days of manifests listed per check: FRESH_MS is 1.5 days, so 4 leaves room for a missed night. */
const WINDOW_DAYS = 4;

/** A manifest key: `db/<env>/<YYYY-MM-DD>.<ok|failed>.json`. The pre-2026-11-29 `<day>.json` is not one. */
const MANIFEST_KEY = /\/(\d{4}-\d{2}-\d{2})\.(ok|failed)\.json$/;

/** Pure: the state from the manifests found in the window (any order) and whether any exist at all. */
export function toDbBackupHealth(manifests: readonly DbBackupManifest[], anyEver: boolean, nowMs: number): DbBackupHealth {
  if (manifests.length === 0) return { state: anyEver ? "stale" : "pending", lastSucceededAt: null };
  const byTime = [...manifests].sort((a, b) => Date.parse(b.finished_at) - Date.parse(a.finished_at));
  const lastOk = byTime.find((m) => m.status === "ok");
  const lastSucceededAt = lastOk ? new Date(Date.parse(lastOk.finished_at)).toISOString() : null;
  if (lastOk && nowMs - Date.parse(lastOk.finished_at) < FRESH_MS) return { state: "ok", lastSucceededAt };
  return { state: byTime[0]!.status === "failed" ? "failing" : "stale", lastSucceededAt };
}

/** Pure: the manifests among listed objects — key shape only; the run's time is LastModified. */
export function manifestsFromListing(objects: ReadonlyArray<{ Key?: string; LastModified?: Date }>): DbBackupManifest[] {
  const out: DbBackupManifest[] = [];
  for (const o of objects) {
    const m = o.Key ? MANIFEST_KEY.exec(o.Key) : null;
    if (!m || !o.LastModified) continue;
    out.push({ status: m[2]!, finished_at: o.LastModified.toISOString() });
  }
  return out;
}

/** The first key of the window: everything listed after it is within the last WINDOW_DAYS UTC days. Pure. */
export function windowStartAfter(envName: string, nowMs: number): string {
  const first = new Date(nowMs - (WINDOW_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  return `db/${envName}/${first}`;
}

async function readManifests(env: Env, envName: string, nowMs: number): Promise<{ found: DbBackupManifest[]; anyEver: boolean }> {
  const s3 = new S3Client({
    region: env.STORAGE_BACKUP_S3_REGION!,
    credentials: { accessKeyId: env.STORAGE_BACKUP_AWS_ACCESS_KEY_ID!, secretAccessKey: env.STORAGE_BACKUP_AWS_SECRET_ACCESS_KEY! },
  });
  const Bucket = env.STORAGE_BACKUP_S3_BUCKET!;
  const Prefix = `db/${envName}/`;
  // `YYYY-MM-DD` sorts as text, and `<first day>` sorts before `<first day>.dump`, so StartAfter keeps the window.
  const page = await s3.send(new ListObjectsV2Command({ Bucket, Prefix, StartAfter: windowStartAfter(envName, nowMs) }));
  const found = manifestsFromListing(page.Contents ?? []);
  if (found.length > 0) return { found, anyEver: true };
  // Older manifests of the current shape mean the runs stopped; the old `<day>.json` ones do not count.
  const all = await s3.send(new ListObjectsV2Command({ Bucket, Prefix }));
  return { found, anyEver: manifestsFromListing(all.Contents ?? []).length > 0 };
}

/**
 * Ten minutes, not `/api/version`'s usual 30 s: the answer changes once a night, and an S3 list per
 * monitor poll per api container would be ~20k requests a month for nothing.
 */
const CACHE_TTL_MS = 10 * 60_000;
let cache: { at: number; value: DbBackupHealth } | null = null;

export function resetDbBackupHealthCache(): void {
  cache = null;
}

export async function getDbBackupHealth(
  env: Env,
  now = Date.now(),
  read: typeof readManifests = readManifests,
  envName: string | null = deployEnvironmentName(),
): Promise<DbBackupHealth> {
  if (!storageBackupConfigured(env) || !envName) return { state: "off", lastSucceededAt: null };
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.value;
  let value: DbBackupHealth;
  try {
    const { found, anyEver } = await read(env, envName, now);
    value = toDbBackupHealth(found, anyEver, now);
  } catch {
    value = { state: "unknown", lastSucceededAt: null };
  }
  cache = { at: now, value };
  return value;
}
