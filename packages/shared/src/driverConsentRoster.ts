import type { AppSection } from "./auth.js";
import type { ContactConsentNow } from "./driverContactConsent.js";
import { driverConsentFormStatus, type DriverConsentLinkFacts } from "./driverConsentForm.js";

/**
 * Consent tracking on the Drivers list (ORC-CN4; owner 2026-12-06: "dispatchers and safety follow up on who did
 * not finish signing and call them — mark on the Drivers page who finished and who did not, and sort by it").
 *
 * ── WHO (one list, read by the API's gates and the web's buttons alike) ──────────────────────────────────────
 * Consent belongs to Dispatch AND Safety: dispatchers message drivers, Safety chases the paperwork. Until this step
 * every consent route asked `dispatch` alone, so a safety manager (`dispatch: none`) saw nothing. Viewing either
 * section lets a person read consent; managing either lets them send the form and record a spoken yes. The section
 * matrix (`SECTION_ACCESS`) still decides who holds which section — this names only which sections consent is in.
 */
export const DRIVER_CONSENT_SECTIONS = ["dispatch", "safety"] as const satisfies readonly AppSection[];

/**
 * One driver's consent, as the list reads it. Two sources, never stored twice: the contact grants (0713 — signed
 * form AND spoken yes both write them) decide "agreed" and "said no"; the newest form link (0718) says how far a
 * driver who has not agreed got.
 *
 *   agreed     — texts or calls granted now (a signed form, or a yes recorded by phone)
 *   declined   — nothing granted and at least one channel withdrawn (STOP, "stop calling", told the office)
 *   opened · sent · send_failed · expired · made · not_sent — the form's own status, for everybody else
 */
export const DRIVER_CONSENT_PROGRESS = ["not_sent", "made", "send_failed", "expired", "sent", "opened", "declined", "agreed"] as const;
export type DriverConsentProgress = (typeof DRIVER_CONSENT_PROGRESS)[number];

export const DRIVER_CONSENT_PROGRESS_LABELS: Record<DriverConsentProgress, string> = {
  not_sent: "Not sent",
  made: "Link made, not emailed",
  send_failed: "Email failed",
  expired: "Link expired",
  sent: "Emailed, not opened",
  opened: "Opened, not signed",
  declined: "Said no",
  agreed: "Agreed",
};

/**
 * The badge's tone, beside its label so a word and its colour cannot drift (`lib/badges.ts`'s `toneClass` reads the
 * name). Done green; a driver who opened it but did not sign — the best phone call to make — amber; a send that went
 * wrong red; waiting and not asked plain.
 */
export const DRIVER_CONSENT_PROGRESS_TONES: Record<DriverConsentProgress, "success" | "warning" | "danger" | "info" | "neutral"> = {
  not_sent: "neutral",
  made: "neutral",
  send_failed: "danger",
  expired: "danger",
  sent: "info",
  opened: "warning",
  declined: "neutral",
  agreed: "success",
};

export function driverConsentProgress(now: ContactConsentNow, link: DriverConsentLinkFacts | null, at: Date): DriverConsentProgress {
  if (now.texts === "granted" || now.calls === "granted") return "agreed";
  if (now.texts === "revoked" || now.calls === "revoked") return "declined";
  const form = driverConsentFormStatus(link, at);
  // Signing writes its grants in the same transaction (0718), so a signed link with no grant cannot be read here;
  // were it ever, the signature is still the driver's yes.
  return form === "signed" ? "agreed" : form;
}

/** `GET /api/driver-consent/roster` — one row per driver of the carrier. */
export interface DriverConsentRosterRow {
  driverId: string;
  progress: DriverConsentProgress;
  texts: ContactConsentNow["texts"];
  calls: ContactConsentNow["calls"];
  /**
   * How an `agreed` driver agreed: the signed form; the owner's attestation for a company driver (D-ORC121, method
   * `attested` on a standing grant); else a yes recorded by the office. Null otherwise.
   */
  agreedBy: "form" | "attested" | "phone" | null;
  signedAt: string | null;
  sentAt: string | null;
  openedAt: string | null;
}
export interface DriverConsentRosterResponse {
  drivers: DriverConsentRosterRow[];
}

/** A standing grant the owner's attestation wrote (D-ORC121), on either channel. */
const attestedNow = (now: ContactConsentNow): boolean =>
  (now.texts === "granted" && now.textsMethod === "attested") || (now.calls === "granted" && now.callsMethod === "attested");

export function driverConsentRosterRow(driverId: string, now: ContactConsentNow, link: DriverConsentLinkFacts | null, at: Date): DriverConsentRosterRow {
  const progress = driverConsentProgress(now, link, at);
  return {
    driverId,
    progress,
    texts: now.texts,
    calls: now.calls,
    agreedBy: progress !== "agreed" ? null : link?.signedAt ? "form" : attestedNow(now) ? "attested" : "phone",
    signedAt: link?.signedAt ?? null,
    sentAt: link?.email?.at ?? null,
    openedAt: link?.openedAt ?? null,
  };
}

/**
 * The Drivers list's Consent filter (`?consent=`). "Not finished" is the follow-up list: everybody who neither agreed
 * nor said no. The other words split it by what the caller says on the phone.
 */
export const DRIVER_CONSENT_FILTERS = ["finished", "unfinished", "opened", "sent", "not_sent", "problem", "declined"] as const;
export type DriverConsentFilter = (typeof DRIVER_CONSENT_FILTERS)[number];

export const DRIVER_CONSENT_FILTER_LABELS: Record<DriverConsentFilter, string> = {
  finished: "Agreed",
  unfinished: "Not finished",
  opened: "Opened, not signed",
  sent: "Emailed, not opened",
  not_sent: "Not sent yet",
  problem: "Email failed or link expired",
  declined: "Said no",
};

/** A driver absent from the read (the read not back yet) matches no word: an unknown is never counted as done or not. */
export function matchesDriverConsentFilter(progress: DriverConsentProgress | null, filter: string): boolean {
  if (!filter) return true;
  if (!progress) return false;
  switch (filter as DriverConsentFilter) {
    case "finished": return progress === "agreed";
    case "unfinished": return progress !== "agreed" && progress !== "declined";
    case "opened": return progress === "opened";
    case "sent": return progress === "sent";
    case "not_sent": return progress === "not_sent" || progress === "made";
    case "problem": return progress === "send_failed" || progress === "expired";
    case "declined": return progress === "declined";
    default: return true;
  }
}

/** Sort rank: ascending puts the least-done first (not sent … opened), then said no, then agreed. */
export const driverConsentRank = (progress: DriverConsentProgress): number => DRIVER_CONSENT_PROGRESS.indexOf(progress);
