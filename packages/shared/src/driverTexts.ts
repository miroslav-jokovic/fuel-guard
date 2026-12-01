/**
 * The driver-operations texting line's words (D-TR19, IDLE-TEXTS D-IT10): what the office reads to the
 * person, what it confirms on their behalf, and what the texts and the HELP answer say.
 *
 * ── WHY THE SCRIPT IS CODE, NOT A NOTE TO THE OFFICE ──────────────────────────────────────────────
 * The toll-free verification for this number (Telnyx request 927fc6df…, filed 2026-11-29) was rejected
 * on 2026-12-01: "Verbal Consent Script Must Be Provided for Approval". The filing described a verbal
 * opt-in but not the words said. A script that lives only in the filing drifts from what the office
 * actually says; so the script is one function here, printed on the office's Send box where the
 * office reads it out, printed on `/sms-terms#driver-texts` where a reviewer or a driver reads it,
 * and copied into the filing from the same place. Changing a word here means filing it again.
 *
 * The script and the consent name idle-engine reminders by name (D-IT10): texting operational alerts
 * from a number filed only for training links is the classic cause of carrier filtering.
 */

/**
 * The words the office member says to the person, by phone or in person, before the first text. Every
 * element a carrier reviewer looks for is spoken: who is texting, what about, how often, the cost, STOP
 * and HELP, that saying no changes nothing, and where the terms are. The question comes last, so the
 * answer is to all of it. It fits the filing's 500-character `optInWorkflow` field word for word, with room
 * for the sentence that introduces it (Telnyx caps every free-text field at 500, error 10025).
 */
export const driverTextVerbalScript = (carrier: string, siteHost: string): string =>
  `"This is [your name] from ${carrier.trim() || "[your company name]"}. May we text you at [their mobile number] about ` +
  "your work: safety training links and driving notices, like a reminder to turn off your engine when parked and " +
  "idling? Message frequency varies. Message and data rates may apply. Reply STOP to end, HELP for help. Agreeing is " +
  `optional, not a condition of your job. Terms and privacy: ${siteHost}/sms-terms. Do you agree?"`;

/**
 * What the office member confirms on the person's behalf, after the person said yes to the script, stored
 * word for word with the agreement (`driver_text_numbers.consent_text`, 0666; the column allows 10–600
 * characters). Changing a word means a new version. v2026-12-01 names the script and idle-engine
 * reminders (D-IT10); production held no agreement under the earlier version when it changed
 * (`driver_text_numbers` count 0, read 2026-12-01), so nobody is re-asked.
 */
export const DRIVER_TEXT_CONSENT = {
  version: "driver-texts-2026-12-01",
  text: "I read them the script above and they said yes: they agreed to get texts from us at this number about their safety training and driving work, including idle-engine reminders. Message frequency varies. Message and data rates may apply. They can reply STOP to end, HELP for help.",
} as const;

/** A training link, as texted on the driver-operations number. Names the carrier and how to stop (the carriers require both). */
export const trainingLinkText = (carrier: string, link: string): string =>
  `${carrier.trim() || "Your carrier"}: your safety videos are ready. Watch them only when you are parked: ${link} Reply STOP to end.`;

/** The answer to HELP on the driver-operations number: the programme, where the terms are, how to stop. */
export const driverTextHelpReply = (siteHost: string): string =>
  `Silvicom 360 texts for drivers: safety training and work notices. Help: ${siteHost}/sms-terms. Msg & data rates may apply. Reply STOP to end.`;
