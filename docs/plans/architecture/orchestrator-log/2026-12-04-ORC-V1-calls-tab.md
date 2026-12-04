# 2026-12-04 — ORC-V1: facts travel with the call; call transcripts on Settings → Audit (D-ORC98, D-ORC99)

Lane V. Docs-only. Follows `2026-12-04-ORC-V1-production-readiness.md`. IDs checked against main and every open
PR before use: the coordinator holds D-ORC92–95, lane V holds D-ORC96–97 and Q-ORC49–50.

## Owner rulings, 2026-12-04

- **D-ORC98. The facts travel with the call (Q-ORC49 → (a)).** When V1 dials, it sends the problem's facts in
  `AIAssistantDynamicVariables` on `POST /v2/texml/ai_calls/{app}`. Telnyx gives the request's values precedence
  over the facts webhook, and they cannot time out. The assistant's `dynamic_variables_webhook_url` is removed,
  and D-ORC75's one-time-token facts route is not built. What stays from D-ORC75: only that problem's facts are
  sent, never the driver's record.
- **D-ORC99. Call transcripts are read on a "Calls" tab of the existing Audit page (`/settings/audit`).** The page
  already has tabs (`AuditTab = "activity" | "cards"`, `?tab=` bound to the URL, D-US2). A third value `calls` is a
  tab, not a new page. The orchestrator's "no new pages" ruling of 2026-12-03 stands.
  - The tab lists each call: when, driver, truck, the problem it was for, outcome (answered · voicemail ·
    no answer · busy), our one-line summary, opt-out yes/no, cost. It opens to the spoken transcript.
  - Who may see it derives from the existing section × role matrix — the grant that already opens the Audit page,
    and no hand-written role list. A driver's own words are personal data, so a read is not open to every office
    role by default.
  - The tab belongs to the web lane, named here, not built by V.

## Storage: what is kept, measured on the 2026-12-04 test calls

| What | Size per call (measured) | Kept |
|---|---|---|
| Telnyx's full `conversation_ended` event (tool schemas, settings, metadata) | 3.2–4.7 KB | **never stored**: read once, then dropped |
| Spoken transcript only (driver and assistant lines, `<…>` and reasoning stripped) | 0.1–0.5 KB | see Q-ORC51 |
| Our summary + outcome + cost (one `communication_events` row) | ~0.3 KB | forever: `communication_events` is append-only and in `RETENTION_FORBIDDEN` |
| Audio | — | never (recording off, D-ORC75) |

Storing only the spoken words is about ten times smaller than the raw event. At 20 calls a day the transcripts are
~4 MB a year, and at 100 a day ~18 MB, before Postgres compresses large text (TOAST). That is negligible next to the
database's size. The saving that matters is never storing the raw events.

**Where the transcript lives:** not in `communication_events`, whose rows can never be aged out. It goes in its own
table, keyed to the call's `communication_events` row, so the transcript can follow a retention rule while the
summary and outcome stay. A driver's opt-out is evidence in `driver_message_optouts` (also retention-forbidden), so
deleting a transcript never deletes an opt-out.

## Open question added

- **Q-ORC51. How long is a call transcript kept?** (a) 1 year, then deleted by the retention job — recommended.
  The summary, outcome and any opt-out are kept forever anyway. (b) 4 years, to match the TCPA limitation
  period the consent tables are kept for. (c) 90 days.

## Owner ruling, 2026-12-04 (later)

- **D-ORC100. A call transcript is kept 1 year, then deleted by the retention job (Q-ORC51 → (a)).** The
  transcript table is NOT added to `RETENTION_FORBIDDEN`. The call's `communication_events` row (summary,
  outcome, cost) and any `driver_message_optouts` row are kept forever, as they already are. V1's migration
  creates the transcript table with the age-out rule in the same PR.
