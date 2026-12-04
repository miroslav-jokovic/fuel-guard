# 2026-12-04 — ORC-CN2 DRAFT: changing the driver texting number's carrier filing for the signed consent form

**Status: draft for Miki to approve. NOT submitted.** Nothing has been sent to Telnyx.

## Read this first — submitting it switches the number off for about five days

Telnyx's own help pages say: if you send a new or changed verification for a number that is already
approved, the approval is replaced and **the number cannot send texts until the new filing is approved**
(Telnyx support, "Toll Free Verification Request Guide" and "Toll-Free Messaging"; a PATCH to a filing puts it
back in the review queue — developer guide, "troubleshooting"). Our last two filings each took about five days.

So if we amend **+1 877 503 0525** (the driver number, verified 2026-12-03):

- for ~5 days **no driver gets any text** from us — no training links, no idle reminders — including drivers
  who said yes to the spoken script on the new "Record verbal consent" button;
- idling's start date, Mon 12-14 (D-ORC83), needs consented drivers who can be texted. An amendment sent today
  (Fri 12-04) is approved around Wed 12-09 if nothing goes wrong; one sent Mon 12-07 lands around 12-11 or 12-12.

Three ways to do it. **I recommend (b).**

| | What | Cost | Effect on 12-14 |
|---|---|---|---|
| (a) | Amend the 877 filing now, as the plan said | free | The number is dark ~12-04 → ~12-09. The verbal button collects consent meanwhile, nobody can be texted until approval. One rejection (a fix and resubmit) pushes past 12-14. |
| **(b)** | **Keep 877 as it is (spoken script). Buy a third toll-free number and file it for the signed form + the spoken script.** Move drivers to it once it is verified | ~$1 + $1/month; same ~5 days | 877 keeps sending the whole time. Drivers who say yes by phone are texted from 877 on day one; form signers are texted once the new number is verified. Nothing goes dark. |
| (c) | Ask Telnyx to fast-track an amendment of 877 | free | Telnyx offers "expedite" only for volume increases in its docs; not promised for a change of opt-in. Still dark while it runs. |

(b) needs one owner act (buying the number in Telnyx; I cannot spend money) and one code step (the line
learns which number a consent came through — small). If you prefer (a), the text below is the same; only the
number it is filed for changes.

## What the filing says today (read from Telnyx, 2026-12-04, request 927fc6df…, status Verified)

- Use case: **Mixed**. Volume: **1,000 a month**.
- How people agree: **spoken**, the office reads a script; screenshots of the office's box in 360.
- Sample texts: the training link, and the idle reminder.

## The changes, field by field (plain words; each Telnyx field is capped at 500 characters)

**1. How people agree (`optInWorkflow`) — adds the signed form; keeps the spoken script word for word**

> Two ways, both recorded in our software. (1) Signed form: the office sends the driver a private link to a
> one-page form on 360.silvicominc.com. The form shows the full terms and two separate, unticked boxes: "Text
> me about my work" and "Call me with an automated assistant". The driver ticks what they want, types their
> name and taps Sign. (2) Spoken, by phone or in person: the office reads this script word for word: "This is
> [your name] from Silvicom Inc. May we text you … Do you agree?"

*(The spoken script is the exact current text; it is cut here only for reading. Total length is checked
against 500 characters before submitting — today's field is 481, so the form sentence goes into
`additionalInformation` if it does not fit.)*

**2. Screenshots (`optInWorkflowImageURLs`)** — add three of the signed form (empty, boxes ticked, the
confirmation page), taken from the real form once CN1 is built, kept beside today's three of the office box.
**The amendment cannot be submitted until those screenshots exist** — that is why CN2 follows CN1.

**3. Sample texts (`productionMessageContent`)** — keep both, add a tire notice:

> Tire notice: Silvicom Inc: trailer 5321 reports low tire pressure. Please check it at your next safe stop. Reply STOP to end.

**4. What we send (`useCaseSummary`)** — one added sentence:

> …(3) safety notices about the truck or trailer they are driving, such as low tire pressure. … Drivers agree
> by a signed web form or by the spoken script in the opt-in field.

**5. Extra notes (`additionalInformation`)** — replace the first sentence:

> Consent is recorded per driver and per channel (texts, and separately automated calls), with the exact words
> shown, the time, and for the form the signer's IP address and browser. STOP, START and HELP are handled
> automatically; STOP also ends automated calls about the same topic only if the driver asks.

**Unchanged:** business details, volume (1,000/month — the plan's CN3 raises it after two measured weeks if
needed), terms and privacy links, HELP reply, opt-in keyword START.

## Calls are not part of this filing

Toll-free text verification covers text messages only. The automated call is a separate consent (D-ORC72e) the
form and the spoken calls question collect; nothing about calls needs the carrier's approval. Voice calls'
own rules (an AI voice is an "artificial voice", FCC 24-17) are met by the separate calls box.

## Decisions needed from Miki

1. **(a), (b) or (c)** above. Recommendation (b).
2. If (b): buy one toll-free number in Telnyx (Numbers → Search → toll-free → buy), ~$1. I file it the same day
   the form's screenshots exist.
3. Approve the wording of changes 1, 3, 4 and 5 (or edit them here).
