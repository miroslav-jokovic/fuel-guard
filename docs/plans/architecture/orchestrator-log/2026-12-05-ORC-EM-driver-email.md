# 2026-12-05 — ORC-EM: a driver's email the office can see, trust and correct (lane ORANGE)

## Why

The consent form (ORC-CN1b, D-ORC80) goes by email, so the roster's email is now load-bearing. The owner ruled on
2026-12-05 that every driver's email is in McLeod, typed into the **Spouse Name** field because McLeod has no
email field. Measured on production the same day (read-only, figures only — no address leaves the database):

- 204 active drivers; 190 carry an email (written by the McLeod sweep, `rosterFields.ts` `set("email")`).
- **7 are exactly 28 characters** — McLeod's `name_of_spouse` is `char(28)`, so these are cut.
- **At least 4 end ".co"** (gmail.co, yahoo.co). The agent's own filter (`tools/mcleod-agent/roster.mjs`
  `usableEmail`) keeps a 28-character value when it "still ends in a TLD", and ".co" is one. They pass any regex
  and bounce.
- The email is shown **nowhere** in the web app, and an office edit is **overwritten by the next sweep**: `email` is
  not one of `DRIVER_IDENTITY_FIELDS`, so editing it claims nothing.

**The rule run against production (2026-12-05, read-only, counts only):** of 204 active drivers, **21** land on
the "Email to fix" list: 14 missing, 3 cut domains (2 → gmail.com, 1 → yahoo.com) and 4 at McLeod's
28-character limit. The 7 cut-off ones are the same 7 that sit at exactly 28 characters.

## Decisions

- **D-ORC114. The office's email correction is a claim on the email field only** (SEND-PAPERS-PLAN Q-PS1 → (a)).
  New column `drivers.email_source` (0723): `'mcleod'` = the sweep wrote it; `'manual'` = the office typed it in
  360; NULL = written before 0723. The sweep never overwrites a `'manual'` email and fills the address when 360 has
  none. Claiming the whole row to `'manual'` is rejected: it would stop McLeod maintaining the licence, medical
  card, hire date and address, the 0286 trailer-VIN failure again. Every edit writes the existing `driver.updated`
  audit row, which now also says the email was claimed.
- **D-ORC115. One "looks cut off" rule, in `packages/shared/src/driverEmail.ts`.** Two findings:
  `cut_domain` — the domain is a proper prefix of a well-known mail domain (`WELL_KNOWN_MAIL_DOMAINS`; the cut forms
  are derived, never listed), from any source; `at_mcleod_limit` — the value is exactly 28 characters and the
  office did not type it. Saving a 28-character address in 360 is the person confirming it, which clears the
  second finding; a cut domain is refused at save. The driver page, the Drivers list filter, the PATCH and the
  consent send all call this one function.
- **D-ORC116. The fix list is a filter on the Drivers list, not a page.** "Email to fix" = missing or looks cut
  off, so the office can correct them before consent forms go out.

## Open

- **Q-ORC53. Should an applicant's own email count as typed in 360?** An applicant types their address into the
  application; 0594 moves an office correction onto the roster. Neither stamps `email_source`, so when McLeod's
  hire arrives the sweep overwrites the applicant's whole address with McLeod's 28-character copy. Candidates:
  (a) the application paths stamp `'manual'`, so the applicant's address survives the hire; (b) leave it — McLeod
  is the record and the office re-types; (c) the sweep keeps whichever is longer. **Recommend (a):** the applicant
  typed it in 360 and it is the only whole copy that exists; (c) is a guess dressed as a rule.

## Handoff to CYAN (consent send)

ORANGE owns the rule; CYAN owns the send. The bulk planner (`planDriverConsentBulk`) and the per-driver send
should refuse an address where `emailLooksCutOff(email, emailSource)` is true, name the driver in a new
`withCutOffEmail` group, and show `driverEmailProblemText(driverEmailProblem(email, emailSource))` as the reason.
`emailSource` reaches the API once 0723 is on main and the reader PR (ORC-EM2) ships.

## Steps

| Step | What | Migration |
|---|---|---|
| ORC-EM0 | `drivers.email_source` (#3064) | 0723 |
| ORC-EM1 | The shared rule + this entry | — |
| ORC-EM2 | Sweep honours the claim; PATCH claims + refuses a cut domain; driver page shows email, source and warning; Drivers list "Email to fix" filter | — (reads 0723) |
| ORC-EM3 | Consent send refuses a cut-off address (CYAN) | — |
