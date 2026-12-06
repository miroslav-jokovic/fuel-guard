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

**The rule run against production (2026-12-05, read-only, no address printed):** of 204 active drivers, **18** land
on the "Email to fix" list: 14 missing and 4 cut off. Of the 7 values at exactly 28 characters, 3 end in a whole
`gmail.com` and are whole — truncation removes the END of a string — so the rule does not flag them (the first
version did, and counted 21). The 4 cut ones all end `.co`:

| Domain stored | Mail server (DNS MX, 2026-12-05) | Whole address |
|---|---|---|
| `gmail.co` (2 drivers) | null MX (`0 .`) — refuses all mail | same + `m` → `gmail.com` |
| `yahoo.co` (1) | null MX — refuses all mail | same + `m` → `yahoo.com` |
| a carrier's own domain `.co` (1) | none; its `.com` receives mail on Microsoft 365 | same + `m` |

Each is 28 characters, so each whole address is the same 29 with the `m` McLeod's `char(28)` dropped. None has a
second copy in 360 (`application_invitations.email`: none of the 4 came through the application). **The whole
addresses cannot go back into McLeod** — 29 characters do not fit — so they live in 360 as office-typed
(`email_source = 'manual'`) and the sweep leaves them alone (D-ORC114).

## Decisions

- **D-ORC114. The office's email correction is a claim on the email field only** (SEND-PAPERS-PLAN Q-PS1 → (a)).
  New column `drivers.email_source` (0724): `'mcleod'` = the sweep wrote it; `'manual'` = the office typed it in
  360; NULL = written before 0724. The sweep never overwrites a `'manual'` email and fills the address when 360 has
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

- **D-ORC119. An applicant's own email is typed in 360 (Q-ORC53 → (a), 2026-12-06, owner delegated the ruling:
  "rule on these questions with the best solution in flow with our app").** The application is where the
  only whole copy is typed; McLeod's is a 28-character field. So every applicant email carries
  `email_source = 'manual'`: new rows already did through `createDriverRecord` (ORC-EM2), and 0726 stamps
  the 5 production applicant rows made before 0724 and makes 0594's office correction stamp what it writes.
  McLeod's hire then keeps the applicant's address; the office can still change it in Edit driver, and
  clearing it hands it to McLeod. (b) would make the office repair every hire; (c) "keep the longer one" is a
  guess dressed as a rule — a driver who gave payroll a NEW, shorter address would be kept on the old one.
  Measured before ruling (prod, read-only, 2026-12-06): 5 applicants, all with an email; 1 driver hired from
  an application so far, whose email still matches it, so nothing to repair backwards.

## Open

- ~~**Q-ORC53.**~~ → **(a), D-ORC119 (2026-12-06).** **Q-ORC53. Should an applicant's own email count as typed in 360?** An applicant types their address into the
  application; 0594 moves an office correction onto the roster. Neither stamps `email_source`, so when McLeod's
  hire arrives the sweep overwrites the applicant's whole address with McLeod's 28-character copy. Candidates:
  (a) the application paths stamp `'manual'`, so the applicant's address survives the hire; (b) leave it — McLeod
  is the record and the office re-types; (c) the sweep keeps whichever is longer. **Recommend (a):** the applicant
  typed it in 360 and it is the only whole copy that exists; (c) is a guess dressed as a rule.

## Handoff to CYAN (consent send)

ORANGE owns the rule; CYAN owns the send. The bulk planner (`planDriverConsentBulk`) and the per-driver send
should refuse an address where `emailLooksCutOff(email, emailSource)` is true, name the driver in a new
`withCutOffEmail` group, and show `driverEmailProblemText(driverEmailProblem(email, emailSource))` as the reason.
`emailSource` reaches the API once 0724 is on main and the reader PR (ORC-EM2) ships.

## Steps

| Step | What | Migration |
|---|---|---|
| ORC-EM0 | `drivers.email_source` (#3064) | 0724 |
| ORC-EM1 | The shared rule + this entry | — |
| ORC-EM2 | Sweep honours the claim; PATCH claims + refuses a cut domain; driver page shows email, source and warning; Drivers list "Email to fix" filter — **merged #3077** | — (reads 0724) |
| ORC-EM3 | Consent send refuses a cut-off address (CYAN) | — |
| ORC-EM5 | Applicant emails are typed in 360 (D-ORC119): backfill + 0594 stamps the source | 0726 |
| ORC-EM4 | Correct the 4 cut-off addresses above (owner asked 2026-12-05) through the audited driver PATCH, so each is a `driver.updated` row with `claimedEmail`. **Only after ORC-EM2 is on production**: before it, the next McLeod sweep writes the cut copy back. The 14 missing ones need the driver — the "Email to fix" filter is the office's list. | — |

### 2026-12-05 — ORC-EM2 merged (#3077), and where the email lives after DP5

The first build gave the email its own editor in the driver page's inline contact section. While #3077 was
in CI, DRIVER-PAGE-REDESIGN-PLAN DP5 (#3078) replaced that section with read-only Overview cards and ONE
Edit driver drawer (D-DP6). Keeping a separate email editor would have been a second driver editor beside
the drawer, so the email moved with the design instead: the Contact card shows the address, its source and
the cut-off sentence (`DriverEmailValue.vue`), and the drawer's form (`DriverForm`, detail mode) has an Email
field that refuses a cut domain by the shared rule and says, once changed, that McLeod stops changing it.
The email is not one of `DRIVER_OFFICE_FIELDS` because McLeod writes it; `SANCTIONED_DRIVER_EDITORS` did not
grow. Desk and phone screenshots are in #3077. Next: ORC-EM4 once a release carries #3077 to production;
ORC-EM3 is CYAN's.

### 2026-12-06 — Q-ORC53 ruled (a), D-ORC119; ORC-EM5 = 0726

`0726_applicant_email_is_typed_in_360.sql` (backfill + 0594's function stamps 'manual'), matrix
`supabase/tests/applicant-email-source.test.mjs` ("an applicant's email from before 0724 becomes typed in 360",
"⚠ a hired driver's email is never claimed by the backfill"). Migration-only PR; no reader changes, so it ships
alone. Still open: ORC-EM3 (CYAN), ORC-EM4 (after a release carries #3077 and 0726 to production).
