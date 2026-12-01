import { Router } from "express";
import { recruitmentEmploymentRouter } from "./employment.js";
import { recruitmentAuthorizationsRouter } from "./authorizations.js";
import { recruitmentPspRouter } from "../../psp/index.js";
import { recruitmentPspOrdersRouter } from "../../psp/index.js";
import { recruitmentHireRouter } from "./hire.js";
import { recruitmentInquiriesRouter } from "./inquiries.js";
import { recruitmentApplicationInvitesRouter } from "./applicationInvites.js";
import { recruitmentDispositionsRouter } from "./dispositions.js";
import { recruitmentApplicationReviewRouter } from "./applicationReview.js";
import { recruitmentApplicationSsnRouter } from "./applicationSsn.js";
import { recruitmentWordingRouter } from "./wording.js";
import { recruitmentChecklistRouter } from "./checklist.js";
import { recruitmentHiringEvidenceRouter } from "./hiringEvidence.js";
import { recruitmentPaperApplicationRouter } from "./paperApplication.js";
import { recruitmentPaperHandbookRouter } from "./paperHandbook.js";
import { mvrCheckRouter } from "./mvrCheck.js";
import { recruitmentRoadTestRouter } from "./roadTest.js";
import { recruitmentHandbookRouter } from "./handbook.js";
import { recruitmentSettingsRouter } from "./settings.js";
import { recruitmentSmsConsentRouter } from "./smsConsent.js";
import { recruitmentTemplatesRouter } from "./templates.js";
import { recruitmentTravelRouter } from "./travel.js";
import { recruitmentDrugTestRouter } from "./drugTest.js";
import { recruitmentEmployerCallsRouter } from "./employerCalls.js";
import { recruitmentPurgeRouter } from "./purge.js";
import { recruitmentSelfieRouter } from "./selfie.js";
import { recruitmentNotesRouter } from "./notes.js";
import { recruitmentEmploymentGapsRouter } from "./employmentGaps.js";
import { recruitmentOrientationVideosRouter } from "./orientationVideos.js";
import { recruitmentCarrierStepsRouter } from "./carrierSteps.js";
import { recruitmentCarrierQuestionsRouter } from "./carrierQuestions.js";
import { recruitmentApplicantDocumentsRouter } from "./applicantDocuments.js";
import { recruitmentMessageWordingRouter } from "./messageWording.js";
import { recruitmentLeadsRouter } from "./leads.js";
import { recruitmentHiringSetupRouter } from "./hiringSetup.js";
import { recruitmentPlaceSuggestRouter } from "./placeSuggest.js";
import { recruitmentTenstreetRouter } from "./tenstreet.js";
import { recruitmentLeadTenstreetRouter } from "./leadTenstreet.js";
import { recruitmentCareersPageRouter } from "./careersPage.js";

/**
 * Everything mounted at `/api/recruitment`, composed in one place.
 *
 * The section grew a router per subject as the 500-line file budget split it — applicants and their
 * employment list, the signed disclosures, the PSP records, and the hire that hands the file to DQF.
 * They stay separate files because they are separate subjects with separate guards; they are
 * composed here so `createApp` mounts a section rather than a list of its parts, which is also what
 * kept that function inside its own budget.
 */
export function recruitmentRouter(): Router {
  const router = Router();
  router.use(recruitmentEmploymentRouter()); // applicant pipeline + §391.21(b)(10)-(11) history
  router.use(recruitmentAuthorizationsRouter()); // the signed disclosures a screening pull needs
  router.use(recruitmentPspRouter()); // PSP records already bought on the portal (P14)
  router.use(recruitmentPspOrdersRouter()); // ordering a record, which spends money (P9)
  router.use(recruitmentApplicationInvitesRouter()); // the link that carries an applicant to the form (H5)
  router.use(recruitmentInquiriesRouter()); // the §391.23 previous-employer inquiry record (E3)
  router.use(recruitmentHireRouter()); // applicant -> driver, and the evidence handoff (H8)
  router.use(recruitmentDispositionsRouter()); // the other exit: why an application ended without one (0238)
  router.use(recruitmentApplicationReviewRouter()); // read, correct and approve an application before it is signed (F4)
  router.use(recruitmentApplicationSsnRouter()); // replace an applicant's SSN; read it whole with "See the full SSN" (Q-AM17)
  router.use(recruitmentWordingRouter()); // the carrier publishes its own instrument wording (0338)
  router.use(recruitmentChecklistRouter()); // where one applicant has got to, folded from evidence (B3)
  router.use(recruitmentHiringEvidenceRouter()); // the MVR, the Clearinghouse query and the drug test, recorded (D1)
  router.use(recruitmentPaperApplicationRouter()); // the application signed in ink, scanned in the office (AS-5, D-AS6)
  router.use(recruitmentPaperHandbookRouter()); // the handbook signed in ink, scanned in the office (AS-5, D-AS3)
  router.use(mvrCheckRouter()); // the AI check of a dropped driving record (HIRING-WORKFLOW-AUDIT §14 OF6b)
  router.use(recruitmentRoadTestRouter()); // the §391.31 road test and its examiners (D2)
  router.use(recruitmentSettingsRouter()); // the link lifetime and reminder, Settings → Recruiting (Q-AW41)
  router.use(recruitmentHandbookRouter()); // the driver handbook and its Representatives (D-HB1..5)
  router.use(recruitmentSmsConsentRouter()); // whether a text reaches an applicant, and recording a stop asked for off-text (SMS4)
  router.use(recruitmentTemplatesRouter()); // blank documents to print when the electronic path fails (MV2)
  router.use(recruitmentTravelRouter()); // the applicant's trip to the office, refused until screening is done (D-AW7)
  router.use(recruitmentDrugTestRouter()); // where and when the applicant goes for the drug test (D-AW6)
  router.use(recruitmentEmployerCallsRouter()); // previous employers verified by phone before filing (D-AW8)
  router.use(recruitmentPurgeRouter()); // an admin deletes an applicant who was never hired (Q-AW40)
  router.use(recruitmentSelfieRouter()); // the selfie beside the licence photo, read by a person (AW6)
  router.use(recruitmentNotesRouter()); // the office's notes and the derived activity list (§9 P10)
  router.use(recruitmentEmploymentGapsRouter()); // gaps the office records after signing (HW5c, 0538)
  router.use(recruitmentOrientationVideosRouter()); // the carrier's video links and an applicant's "I watched these" (HW8a)
  router.use(recruitmentCarrierStepsRouter()); // the carrier's own hiring steps and the office's tick on each (§10 CE2, 0545)
  router.use(recruitmentCarrierQuestionsRouter()); // the carrier's own application questions (§15.3 CQ2, 0567)
  router.use(recruitmentApplicantDocumentsRouter()); // the applicant's papers, and the office's upload (§9 P9)
  router.use(recruitmentMessageWordingRouter()); // the carrier's wording for the messages an applicant is sent (§12 MT2, 0551)
  router.use(recruitmentLeadsRouter()); // the lead queue, a lead entered by hand, and a lead made an applicant (ads D1, 0553/0554)
  router.use(recruitmentHiringSetupRouter()); // hiring profiles and openings, each save a new version (ads D1c2, 0553/0554)
  router.use(recruitmentPlaceSuggestRouter()); // a yard or town typed into an opening's area, as a point (Q-AD44 (a))
  router.use(recruitmentTenstreetRouter()); // Settings › Recruiting › Tenstreet: Company ID, mode, the address (TENSTREET-INTAKE-PLAN TS4)
  router.use(recruitmentLeadTenstreetRouter()); // the lead drawer's "From Tenstreet", from the newest post (TENSTREET-INTAKE-PLAN TS5)
  router.use(recruitmentCareersPageRouter()); // Settings › Recruiting › Careers page: the public apply page's address and contact (APPLY-PAGE-PLAN AP1)
  return router;
}
