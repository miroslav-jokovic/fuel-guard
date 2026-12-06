/**
 * A driver's email: where it came from, and whether it can be trusted to arrive (D-ORC114–D-ORC116).
 *
 * The carrier keeps every driver's email in McLeod's `name_of_spouse` column, because McLeod has no email
 * field (owner, 2026-12-05). The column is char(28), and the McLeod agent's own filter
 * (`tools/mcleod-agent/roster.mjs` `usableEmail`) keeps a 28-character value when it "still ends in a TLD" —
 * which "jsmith1975@gmail.co" does. Measured on production the same day, read-only: 190 of 204 active
 * drivers have an email, 7 are exactly 28 characters, and at least 4 end ".co" (gmail.co, yahoo.co). Each
 * of those passes an address regex and bounces.
 *
 * This file is the ONE rule. The driver page warns with it, the Drivers list filters with it, the driver
 * PATCH refuses a cut-off domain with it, and the consent send (lane CYAN, `driverConsentForm.ts`) refuses
 * to email an address it flags. Nothing restates the domain list or the 28.
 */

/** McLeod's `driver.name_of_spouse` is char(28): a longer address cannot come out of McLeod whole. */
export const MCLEOD_EMAIL_MAX_LENGTH = 28;

/**
 * Mail domains drivers actually use, whole. The cut-off forms are DERIVED from these (every proper prefix
 * that still holds the whole first label: "gmail.co", "gmail.c", "gmail."), never listed, so adding a
 * domain here is the only edit a new provider needs.
 */
export const WELL_KNOWN_MAIL_DOMAINS = [
  "gmail.com", "googlemail.com",
  "yahoo.com", "ymail.com", "rocketmail.com",
  "hotmail.com", "outlook.com", "live.com", "msn.com",
  "aol.com", "icloud.com", "me.com", "mac.com",
  "comcast.net", "att.net", "sbcglobal.net", "bellsouth.net", "verizon.net", "charter.net", "cox.net",
  "protonmail.com", "proton.me", "mail.com", "gmx.com", "zoho.com",
] as const;

/** Who owns `drivers.email` (0724). NULL on a row = written before 0724, origin not recorded. */
export const DRIVER_EMAIL_SOURCES = ["mcleod", "manual"] as const;
export type DriverEmailSource = (typeof DRIVER_EMAIL_SOURCES)[number];

export type DriverEmailProblem =
  | { kind: "missing" }
  /** The domain is the start of a well-known one: "gmail.co" is "gmail.com" with its end cut off. */
  | { kind: "cut_domain"; domain: string; likely: string }
  /** McLeod's value fills its whole column, so the end may be missing. Not said of an office-typed one. */
  | { kind: "at_mcleod_limit" };

/** The cut-off domain's likely whole form, or null when the domain is whole or not one we know. */
export function cutOffMailDomain(domain: string): string | null {
  const d = domain.trim().toLowerCase();
  if (!d) return null;
  for (const known of WELL_KNOWN_MAIL_DOMAINS) {
    const label = known.slice(0, known.indexOf("."));
    if (d !== known && known.startsWith(d) && d.startsWith(label)) return known;
  }
  return null;
}

/**
 * What is wrong with this driver's email, or null when nothing is.
 *
 * - `cut_domain` holds for ANY source: an office typo of "gmail.co" bounces exactly like McLeod's cut.
 * - `at_mcleod_limit` holds only when the office has not typed it (`source` is not 'manual') and the value
 *   does not end in a whole well-known domain. A person who saved a 28-character address in 360 has
 *   confirmed it, and that is the way out of the warning.
 */
export function driverEmailProblem(
  email: string | null | undefined,
  source: DriverEmailSource | null | undefined,
): DriverEmailProblem | null {
  const v = (email ?? "").trim();
  if (!v) return { kind: "missing" };
  const domain = v.slice(v.lastIndexOf("@") + 1);
  const likely = cutOffMailDomain(domain);
  if (likely) return { kind: "cut_domain", domain: domain.toLowerCase(), likely };
  // Truncation removes the END of a string, so a value that still ends in a whole well-known domain was
  // not cut. Measured 2026-12-05: 3 of the 4 production values at the limit end in "gmail.com" and are
  // whole; flagging them would send the office to "fix" three good addresses.
  const wholeKnown = (WELL_KNOWN_MAIL_DOMAINS as readonly string[]).includes(domain.toLowerCase());
  if (source !== "manual" && v.length === MCLEOD_EMAIL_MAX_LENGTH && !wholeKnown) return { kind: "at_mcleod_limit" };
  return null;
}

/** True when an address is present but must not be mailed until a person checks it. */
export function emailLooksCutOff(email: string | null | undefined, source: DriverEmailSource | null | undefined): boolean {
  const p = driverEmailProblem(email, source);
  return p !== null && p.kind !== "missing";
}

/** The office's sentence for a problem — one wording on the page, in the list and in a refused send. */
export function driverEmailProblemText(p: DriverEmailProblem): string {
  switch (p.kind) {
    case "missing":
      return "No email on file.";
    case "cut_domain":
      return `Looks cut off: it ends in "${p.domain}", which is probably "${p.likely}". Mail to it bounces.`;
    case "at_mcleod_limit":
      return `Looks cut off: McLeod keeps only ${MCLEOD_EMAIL_MAX_LENGTH} characters and this address uses all of them. Check it with the driver and save it here.`;
  }
}

/**
 * The office's sentence when a present address must not be mailed, or null when it may (or there is none). The one
 * reader the driver page's Contact card, its consent panel and every consent send call (ORC-CN1d/CN1e: the same
 * email, the same warning, wherever it shows).
 */
export function driverEmailCutOff(email: string | null | undefined, source: DriverEmailSource | null | undefined): string | null {
  const p = driverEmailProblem(email, source);
  return p && p.kind !== "missing" ? driverEmailProblemText(p) : null;
}
