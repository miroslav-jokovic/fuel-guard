import { describe, it, expect, beforeEach } from "vitest";
import type { Env } from "../../env.js";
import { testEnv } from "../../testing/testEnv.js";
import { FRESH_MS, storageBackupHealthy } from "./storageBackupHealth.js";
import { getDbBackupHealth, manifestsFromListing, resetDbBackupHealthCache, toDbBackupHealth, windowStartAfter } from "./dbBackupHealth.js";

/**
 * PH-02 — the nightly database backup as `/api/version` reports it. The host writes a manifest on
 * success AND on failure (infra/server/db-backup.sh); these cases pin how each pattern of manifests
 * reads, and that a read failure is never a green light.
 */
const NOW = Date.parse("2026-11-29T15:00:00Z");
const H = 3_600_000;
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const ok = (msAgo: number) => ({ status: "ok", finished_at: at(msAgo) });
const failed = (msAgo: number) => ({ status: "failed", finished_at: at(msAgo) });

describe("toDbBackupHealth", () => {
  it("is pending before the first night, and stale when manifests exist but none in the window", () => {
    expect(toDbBackupHealth([], false, NOW)).toEqual({ state: "pending", lastSucceededAt: null });
    expect(toDbBackupHealth([], true, NOW)).toEqual({ state: "stale", lastSucceededAt: null });
  });

  it("is ok when the newest success is within FRESH_MS, even after one failed night", () => {
    expect(toDbBackupHealth([ok(6 * H)], true, NOW)).toEqual({ state: "ok", lastSucceededAt: at(6 * H) });
    expect(toDbBackupHealth([failed(2 * H), ok(26 * H)], true, NOW).state).toBe("ok");
  });

  it("is failing when nothing succeeded within FRESH_MS and the newest run says failed", () => {
    expect(toDbBackupHealth([failed(2 * H), failed(26 * H)], true, NOW)).toEqual({ state: "failing", lastSucceededAt: null });
    expect(toDbBackupHealth([ok(FRESH_MS + 30 * H), failed(4 * H)], true, NOW).state).toBe("failing");
  });

  it("is stale when the newest manifest is an old success: the runs stopped", () => {
    expect(toDbBackupHealth([ok(FRESH_MS + H)], true, NOW)).toEqual({ state: "stale", lastSucceededAt: at(FRESH_MS + H) });
  });

  it("shares storageBackup's health rule: pending and ok are healthy, the rest page", () => {
    expect(["off", "pending", "ok"].every((s) => storageBackupHealthy(s as never))).toBe(true);
    expect(["failing", "stale", "unknown"].some((s) => storageBackupHealthy(s as never))).toBe(false);
  });
});

describe("manifestsFromListing / windowStartAfter — the outcome is read from the KEY, never the body", () => {
  const at = (iso: string) => new Date(iso);
  it("takes <day>.ok.json and <day>.failed.json with LastModified as the time, and nothing else", () => {
    expect(
      manifestsFromListing([
        { Key: "db/production/2026-11-29.ok.json", LastModified: at("2026-11-29T09:41:00Z") },
        { Key: "db/production/2026-11-28.failed.json", LastModified: at("2026-11-28T09:34:31Z") },
        { Key: "db/production/2026-11-29.dump", LastModified: at("2026-11-29T09:40:00Z") },
        // the first night's shape (read with GetObject, which the put-only user is refused) does not count
        { Key: "db/production/2026-11-29.json", LastModified: at("2026-11-29T09:34:31Z") },
        { Key: "db/production/2026-11-27.ok.json" },
      ]),
    ).toEqual([
      { status: "ok", finished_at: "2026-11-29T09:41:00.000Z" },
      { status: "failed", finished_at: "2026-11-28T09:34:31.000Z" },
    ]);
  });

  it("starts the listing so the last four UTC days, and their dumps, are after it", () => {
    const start = windowStartAfter("production", NOW);
    expect(start).toBe("db/production/2026-11-26");
    expect("db/production/2026-11-26.ok.json" > start && "db/production/2026-11-26.dump" > start).toBe(true);
    expect("db/production/2026-11-25.ok.json" > start).toBe(false);
  });
});

describe("getDbBackupHealth", () => {
  const configured = testEnv({
    STORAGE_BACKUP_S3_BUCKET: "b",
    STORAGE_BACKUP_S3_REGION: "us-east-2",
    STORAGE_BACKUP_AWS_ACCESS_KEY_ID: "k",
    STORAGE_BACKUP_AWS_SECRET_ACCESS_KEY: "s",
  });
  beforeEach(() => resetDbBackupHealthCache());

  it("is off without the bucket, or without a deployment name, and reads nothing", async () => {
    const never = async () => {
      throw new Error("must not read");
    };
    expect((await getDbBackupHealth(testEnv(), NOW, never, "production")).state).toBe("off");
    expect((await getDbBackupHealth(configured, NOW, never, null)).state).toBe("off");
  });

  it("reads this environment's manifests and caches the answer for ten minutes", async () => {
    let calls = 0;
    const read = async (_env: Env, envName: string) => {
      calls++;
      expect(envName).toBe("production");
      return { found: [ok(3 * H)], anyEver: true };
    };
    expect((await getDbBackupHealth(configured, NOW, read, "production")).state).toBe("ok");
    expect((await getDbBackupHealth(configured, NOW + 9 * 60_000, read, "production")).state).toBe("ok");
    expect(calls).toBe(1);
    await getDbBackupHealth(configured, NOW + 11 * 60_000, read, "production");
    expect(calls).toBe(2);
  });

  it("reads an S3 listing failure as unknown — never healthy", async () => {
    const broken = async () => {
      throw new Error("AccessDenied");
    };
    const health = await getDbBackupHealth(configured, NOW, broken, "production");
    expect(health).toEqual({ state: "unknown", lastSucceededAt: null });
    expect(storageBackupHealthy(health.state)).toBe(false);
  });
});
