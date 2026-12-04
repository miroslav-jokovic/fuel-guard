/**
 * recruiting — the hiring harness, eleventh module (carved 2026-08-27, docs/ARCHITECTURE.md §4).
 *
 * The applicant's whole path in one place: invitation → public application (wizard, drafts,
 * captures, e-sign consent, SMS) → packet PDF → screening readiness → employment history and
 * employer inquiries → disposition → hire. Owns `driver_applications`, `application_drafts`,
 * `application_invitations`, `application_captures`, `applicant_dispositions`,
 * `employer_inquiries`, `driver_employment_history`, `esign_consents`, `sms_consents`, and
 * `seven_day_statements` (whose roster-route write stays pinned until it migrates here).
 *
 * The two evidence writes the evidence carve-out pinned (`applicationPdf/file.ts`,
 * `employerInquiry.ts`) now flow as the recorded `recruiting -> evidence` edge — filing into the
 * DQ record through the owner's interface. Everything here except SMS remains legally inert
 * until counsel clears the instruments (COUNSEL-REVIEW-PACKAGE): code-complete is not launched,
 * and the gates that hold that line live in the routes, not in this comment.
 */
export { recruitmentRouter } from "./routes/index.js";
export { mvrReportReadGate } from "./mvrReadGate.js";
export { publicApplicationRouter } from "./routes/publicApplication.js";
// The public careers page and its apply form (APPLY-PAGE-PLAN AP2); its Turnstile boot line beside Tenstreet's.
export { publicCareersRouter } from "./routes/publicCareers.js";
export { turnstileBootWarning } from "./careers/applyChecks.js";
export { runApplicationNudgesOnce } from "./applicationNudgeSweep.js";
export { loadScreeningReadiness } from "./screeningReadiness.js";
export { dobCsvTemplate, importDriverDob } from "./dobImport.js";
export { handleInboundSms } from "./applicationSms.js";
export { recordDeliveryReceipt, runSmsOutboxOnce } from "./smsOutbox.js";
export { startSmsOutboxScheduler } from "./smsOutboxScheduler.js";
export { returnToDutyBlocked, returnToDutyStanding } from "./returnToDuty.js";
export { partOneFactsForMedstop } from "./medstopApplicantFacts.js";
// The LeadSink every platform lead enters by (D-AD17): the ads module's intake (B4) is handed this, never a table.
export { recruitingLeadSink } from "./leads/leadSink.js";
// DF-19 (S8h): a driver's referral from the app, through the sink's one road.
export { acceptDriverReferral } from "./leads/driverReferral.js";
export { processTenstreetPost } from "./tenstreet/processPost.js";
export { tenstreetBootWarning } from "./tenstreet/receive.js";
export { TENSTREET_WEBHOOK_PATH, tenstreetWebhookRouter } from "./routes/tenstreetWebhook.js";
export { lookUpMissingPhones, phoneLookupFor } from "./leads/phoneLookup.js";
// S1b (D-AD17): an open opening as an ad brief; the composition root hands it to the ads router.
export { recruitingBriefSource } from "./leads/adBriefSource.js";
export { recruitingLeadOutcomes, recruitingLeadSources } from "./leads/leadOutcomes.js";
export { recruitingLeadQuality } from "./leads/leadQuality.js";
export type { ConfiguredRecipients } from "./leads/leadNotify.js";
// D2c: the alarm on a lead nobody has contacted, and its scheduler.
export { startLeadUncontacted, sweepUncontactedLeads } from "./leads/leadUncontacted.js";
// MSO1: a Med-Stop pre-employment order fills the step's appointment — handed to medstop by app.ts.
export { recordOrderedDrugTest, releaseOrderedDrugTest } from "./applicantDrugTest.js";
export { recordHireFromTms } from "./hireApplicant.js";
// Ask AI's `recruiting_counts` (F21 R6b): the Applicants board's queues, statuses only (D-AI7).
export { assistantRecruiting, recruitingCapability, RECRUITING_WAITING } from "./assistantRecruiting.js";
// The applicant half of sending the safety-training link (D-TR11): handed to the training router by app.ts.
export { applicantTrainingTexter, type ApplicantTexter } from "./trainingLinkText.js";
