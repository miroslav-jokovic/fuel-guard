/**
 * org — identity and platform machinery, seventeenth and last planned module of the re-founding
 * (carved 2026-08-27, docs/ARCHITECTURE.md §3).
 *
 * Owns `organizations`, `memberships`, `invites`, `org_modules`, `org_integrations`, `saved_views`,
 * `integration_credentials`, `org_usage_month`, `audit_logs` (append-only), `jobs`, and
 * `migration_markers`. The surface: invite/member routes with delivery, the audit-log route,
 * the job-queue bookkeeping every scheduler leans on (start/finish/heartbeat/reclaim — the
 * FOR UPDATE SKIP LOCKED contract), data retention (which knows what it may NEVER touch —
 * RETENTION_FORBIDDEN is evidence's law, enforced here), the daily digest, the boot-time schema
 * probe, and storage backup/reconcile. The queue RUNTIME (`queue/`) deliberately stays
 * outside: it is the process fabric every module's handlers register into, not one module's own.
 */
export { invitesRouter } from "./routes/invites.js";
export { aiTokensUsedThisMonth } from "./aiUsage.js";
export { publicInvitesRouter } from "./routes/publicInvites.js";
export { publicPasswordResetRouter } from "./routes/publicPasswordReset.js";
export { memberPasswordResetRouter } from "./routes/memberPasswordReset.js";
export { memberSessionsRouter, mySessionsRouter } from "./routes/memberSessions.js";
export { memberDevicesRouter, myDevicesRouter } from "./routes/memberDevices.js";
export { secondFactorRouter } from "./routes/secondFactor.js";
export { deliverInvite, type InviteDelivery } from "./inviteDelivery.js";
export { membersRouter } from "./routes/members.js";
export { startApiTokenExpiryScheduler } from "./apiKeys/apiKeyExpiry.js";
export { usersWhoManage, usersInRoles, lookupMemberRole, listOfficeMembers, type OfficeMember } from "./memberLookup.js";
export { savedViewsRouter } from "./routes/savedViews.js";
export { orgSettingsRouter } from "./routes/orgSettings.js";
export { dashboardLayoutRouter } from "./routes/dashboardLayout.js";
export { pageViewsRouter } from "./routes/pageViews.js";
export { auditRouter } from "./routes/audit.js";
export { sectionAccessRouter, toOverrides } from "./routes/sectionAccess.js";
// §15.1 (Q-WF4b): named permissions a carrier switches per role, read per request by the image gates.
export { rolePermissionsRouter, loadPermissionGrants } from "./routes/rolePermissions.js";
export { requireNamedPermission, callerNamedPermissions, holdsNamedPermission } from "./namedPermissionGate.js";
export { surfaceAccessRouter, toSurfaceOverrides, surfaceClaimFor } from "./routes/surfaceAccess.js";
// SP10 (Q-SET10): who has access, and the access-review export — reads the two routers' tables.
export { accessReviewRouter } from "./routes/accessReview.js";
// The carrier's own identity, read by any module rendering a filing that must name it (0282).
export { carrierCityStateZip, getCarrierIdentity } from "./carrierIdentity.js";
export type { CarrierIdentity } from "./carrierIdentity.js";
export { jobsRouter } from "./routes/jobs.js";
export * from "./jobs.js";
// 2026-11-03 lead-path audit H1: one keyed object's last good run (the ads leads backfill's catch-up).
export { lastDoneJobByKey } from "./jobsByKey.js";
export { runDataRetention } from "./dataRetention.js";
// The carrier's calendar day — the one definition every "today" read uses (F21 carrier-day fix, 2026-11-11).
export { orgToday, orgTimezone } from "./orgToday.js";
export { generateAndSendDigest } from "./digest.js";
export { startDigestScheduler, markFuelSweepComplete } from "./digestScheduler.js";
export { runSchemaCheck } from "./schemaCheck.js";
export { startStorageReconcileScheduler } from "./storageReconcileScheduler.js";
export { startMemberMailUnblockScheduler } from "./memberMailUnblock.js";
export { startStorageBackupScheduler } from "./storageBackupScheduler.js";
export { getStorageBackupHealth, storageBackupHealthy, type StorageBackupHealth } from "./storageBackupHealth.js";
export { getDbBackupHealth, type DbBackupHealth } from "./dbBackupHealth.js";
export { getRetentionHealth, retentionHealthy, type RetentionHealth } from "./retentionHealth.js";
// The chat ledger's nightly anchor (CHA4) rides on the same bucket; messaging may not import org, so
// `schedulers.ts` hands the target across at the composition root.
export { storageBackupTarget } from "./storageBackupS3.js";
export { sectionManagerIds, surfaceHolders } from "./surfaceHolders.js";
export { stampIntegrationSynced } from "./integrationSync.js";
// INTEGRATION-API-PLAN API-2a: who an API token is, and what it did today.
export { resolveApiKey, forgetApiKey, resetApiKeyCache, addressAllowed, API_KEY_CACHE_MS, type ApiKeyVerdict, type ApiKeyInfo } from "./apiKeys/apiKeyPrincipal.js";
export { recordApiKeyCall, flushApiKeyUsage, resetApiKeyUsage } from "./apiKeys/apiKeyUsage.js";
export { apiKeysRouter } from "./apiKeys/apiKeysRoutes.js";
