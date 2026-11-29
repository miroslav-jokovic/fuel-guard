import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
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
 * (infra/server/db-backup.sh) and writes, beside each archive, a manifest `db/<env>/<day>.json` with
 * `status: "ok" | "failed"` — on failure too, so a failed night is `failing`, never "no run yet".
 * This file reads the newest manifest through the storage backup's own S3 user (list + get only).
 *
 *  · `off`      — the bucket is not configured, or this process has no deployment name (a laptop).
 *  · `pending`  — the bucket holds no manifest for this environment at all: before the first night.
 *  · `ok`       — the newest successful manifest finished within FRESH_MS (36 h).
 *  · `failing`  — nothing successful within FRESH_MS, and the newest manifest says `failed`.
 *  · `stale`    — nothing successful within FRESH_MS, and the newest manifest is an old success:
 *                 the nightly runs stopped (timer gone, server off, run killed before its manifest).
 *  · `unknown`  — S3 could not be read. Never healthy: "I could not check" is not "all good".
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

/** Days of manifests read per check: FRESH_MS is 1.5 days, so 4 leaves room for a missed night. */
const WINDOW_DAYS = 4;

/** Pure: the state from the manifests found in the window (any order) and whether any exist at all. */
export function toDbBackupHealth(manifests: readonly DbBackupManifest[], anyEver: boolean, nowMs: number): DbBackupHealth {
  if (manifests.length === 0) return { state: anyEver ? "stale" : "pending", lastSucceededAt: null };
  const byTime = [...manifests].sort((a, b) => Date.parse(b.finished_at) - Date.parse(a.finished_at));
  const lastOk = byTime.find((m) => m.status === "ok");
  const lastSucceededAt = lastOk ? new Date(Date.parse(lastOk.finished_at)).toISOString() : null;
  if (lastOk && nowMs - Date.parse(lastOk.finished_at) < FRESH_MS) return { state: "ok", lastSucceededAt };
  return { state: byTime[0]!.status === "failed" ? "failing" : "stale", lastSucceededAt };
}

/** The keys to read: `db/<env>/<day>.json` for the last WINDOW_DAYS UTC days, newest first. Pure. */
export function manifestKeys(envName: string, nowMs: number): string[] {
  return Array.from({ length: WINDOW_DAYS }, (_, i) => {
    const day = new Date(nowMs - i * 86_400_000).toISOString().slice(0, 10);
    return `db/${envName}/${day}.json`;
  });
}

async function readManifests(env: Env, envName: string, nowMs: number): Promise<{ found: DbBackupManifest[]; anyEver: boolean }> {
  const s3 = new S3Client({
    region: env.STORAGE_BACKUP_S3_REGION!,
    credentials: { accessKeyId: env.STORAGE_BACKUP_AWS_ACCESS_KEY_ID!, secretAccessKey: env.STORAGE_BACKUP_AWS_SECRET_ACCESS_KEY! },
  });
  const Bucket = env.STORAGE_BACKUP_S3_BUCKET!;
  const keys = manifestKeys(envName, nowMs);
  // One list of the window instead of four blind GETs: a missing day is simply absent, not an error
  // to tell apart from a real failure.
  const page = await s3.send(
    new ListObjectsV2Command({ Bucket, Prefix: `db/${envName}/`, StartAfter: keys[keys.length - 1]!.replace(/\.json$/, "") }),
  );
  const present = new Set((page.Contents ?? []).map((o) => o.Key));
  const wanted = keys.filter((k) => present.has(k));
  const found = await Promise.all(
    wanted.map(async (Key) => {
      const obj = await s3.send(new GetObjectCommand({ Bucket, Key }));
      const m = JSON.parse(await obj.Body!.transformToString()) as Partial<DbBackupManifest>;
      if (typeof m.status !== "string" || typeof m.finished_at !== "string" || !Number.isFinite(Date.parse(m.finished_at))) {
        throw new Error(`malformed manifest ${Key}`);
      }
      return { status: m.status, finished_at: m.finished_at };
    }),
  );
  if (found.length > 0) return { found, anyEver: true };
  const ever = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: `db/${envName}/`, MaxKeys: 1 }));
  return { found, anyEver: (ever.KeyCount ?? 0) > 0 };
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
