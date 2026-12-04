# 2026-12-04 — ORC-V1: what makes the AI driver call production-ready (research + owner rulings)

Lane V. Docs-only. Follows `2026-12-04-ORC-V1-test-call.md`. The owner asked for best practices and real-world use
before V1 is built, "so the calls are reliable and production-ready". Scope, per the owner: **calls only to our own
drivers, never outside the company**, so telemarketing / do-not-call rules are left out on purpose.

Method: four parallel web-research passes on 2026-12-04 (production practice for voice agents; trucking deployments;
the rules that still apply to internal calls; Telnyx's own reliability settings), plus the nine live test calls.
Vendor figures are marked **[vendor]** — most published numbers in this field are marketing.

## The honest answer first

No phone call is 100% reliable: a driver may not answer, have no signal, or be driving. What V1 can promise is:
**every problem a call is for ends in one of three ways — solved on the call, handed to a text/app message, or
put on the office's desk — and none is lost silently.** Every failure is detected, logged, and has a next step.
That is the standard below.

## Owner rulings, 2026-12-04 (D-ORC96–D-ORC97; funding is the coordinator's D-ORC95)

- **Funding — already ruled as D-ORC95 (coordinator, PR #3005): auto-recharge, $100 when below $25.** The owner confirmed the same here. Read
  2026-12-04: auto-recharge is OFF (threshold $0, recharge $10, payment = PayPal). Claude Code's permission check
  refused the change as a billing change, so **the owner sets it** (Portal → Billing → Auto-recharge, or the
  `PATCH /v2/payment/auto_recharge_prefs` call in this log's appendix). Until set, texts and calls stop when $19.02 runs out.
- **D-ORC96. Caller ID: drivers save the number (option (a)).** Toll-free numbers carry no caller name (CNAM),
  and Telnyx's Number Reputation product is "US local numbers only". So the consent portal (CN1) and the first text
  offer a one-tap contact card "Silvicom Inc — +1 877 503 0525". That is lane M's surface, named here, not built
  by V. D-ORC93 gives the consent form its own third toll-free number for texts; calls still come from the 877, so the contact card must list both numbers under "Silvicom Inc". The ~$1 local-number CNAM test (option (b)) was part of the recommendation. It is a purchase, so it waits
  for the owner to confirm the exact number before it is bought.
- **D-ORC97. Transcripts: Telnyx keeps nothing by default; our model writes the summary.** `data_retention:false`
  stays. V1 takes the transcript from the call's own events and writes `communication_events` with our summary,
  never Telnyx's. Telnyx's summary was absent or wrong with retention off (test log). Research could NOT confirm
  that `call.ai_gather.message_history_updated` reaches TeXML outbound calls, or that it is unredacted with
  retention off. So V1's first Shadow call must check it. If the stream is redacted, the owner chooses between
  Telnyx-side text retention (never audio) and no transcript (Q-ORC50 below).

## What other trucking companies learned (real deployments, 2025–2026)

| Who | What the calls do | Lesson for us |
|---|---|---|
| Hirschbach + Augment | Check-ins: reads tracking → **texts** → **calls only if no reply**; 300+ check-ins/week [vendor] | Our rung order (app + SMS first, call third, D-ORC52/§7.1) is the pattern that works |
| PS Transportation + Hyperscale "Vic" | ~4,550 drivers; mostly inbound, now outbound; reads McLeod + telematics before the call; ~90 s calls [vendor] | Read the data first; never ask what the system already knows |
| Samsara Agent Studio (GA 2026-10-13) | Voice passed chat in 4 weeks; geofence, HOS-risk, missed-DVIR calls with manager escalation [vendor] | Short, single-purpose calls with an escalation path |
| Descartes MacroPoint | 3.49 M check calls in a year [vendor] | Volume is proven at scale; quality is the variable |
| **Independent, negative:** FreightWaves' CEO, Trimble Insight 2026-09 | A carrier put AI between dispatch and drivers: "no more productivity … we've upset our drivers" | Automate the transaction, not the relationship. Calls must be rare, relevant, and end with a person reachable |
| Driver forums (TruckersReport) | Drivers hate repeated check calls, calls during a 34-h reset, calls when tracking already shows the answer | ≤ 1 call per problem (D-ORC75), quiet hours, never call when the data already answers |

Successes share: a narrow task, data read before the call, the result written back, an easy hand-off to a person.
Failures share: repeated calls, no context, loops. No deployment publishes a "don't call while driving" rule; we
have one anyway (below).

## The rules that still apply to internal calls

1. **AI voice = "artificial voice"** (FCC 24-17). There is no employer exemption. Our signed form + verbal script
   (texts and calls as separate grants, D-ORC72e/D-ORC81) is more than required. Keep it.
2. **Identification (47 CFR 64.1200(b)).** An artificial-voice message states the business name at the start and
   a call-back number. **Our opening has the name but no call-back number — add it.** The voicemail sentence too.
3. **Opt-out.** FCC 26-67 (in force 2026-11-25) lets an opt-out be category-specific (idling calls vs safety
   calls) and honoured within 10 business days. We honour it on the next action (D-ORC73). Offering "say stop"
   in the call is cheap and is an allowed method — keep it in the opening.
4. **Illinois eavesdropping law (720 ILCS 5/14-2)** covers secretly *transcribing* a call, not only recording it.
   We are in Illinois, so **the opening says the call is transcribed.** **Illinois BIPA:** no voiceprint or speaker
   identification, ever. Telnyx's diarization-type features stay off, and V1 never adds one.
5. **FMCSA 49 CFR 392.82.** A carrier may not "allow or require" hand-held phone use while driving, including when
   stopped in traffic. **No call while the ELD shows Driving or the truck is moving.** Voice-only answers, no
   keypad prompts.
6. **Correction to the plan:** D-ORC75 / §7.1 cite "Texas already requires disclosure within 30 s". That law does
   not exist — Texas SB 140 (2025) has no AI provision, and TRAIGA covers government and health care only.
   California AB 2905 does require automated calls to say an AI voice is used; we do. Named for the coordinator,
   not edited here (lanes don't edit the plan body).

**New opening (recommended, ~10 s):** "Hello, this is an automated assistant calling from Silvicom Inc. This call is
transcribed for our records; you can say 'stop calling' at any time, and you can reach the office at
877-503-0525. I'm calling about truck …"

## Production checklist for V1 (each item is a gate, not a nice-to-have)

**A. Before dialing — decided in code, never by the AI** (research rank #1: enforce consent, hours and frequency
in the dialer, not the LLM)
1. Consent row names calls; no opt-out row (category `calls`, D-ORC73).
2. ELD not Driving and speed 0 (rule 5). 09:00–20:00 at the truck (D-ORC74). ≤ 1 call per problem.
3. Rung 3 only: the app message and SMS went first and got no useful reply (the Hirschbach pattern).
4. Kill switch: one setting stops all calls fleet-wide (O1's drill covers it).

**B. The call (Telnyx settings, research items marked T#)**
5. Facts travel in the call request (`AIAssistantDynamicVariables`), which outranks the webhook and cannot time
   out. Today's test used the facts webhook (1.5 s default timeout; on timeout the call goes on with blank facts
   "best effort"). This changes D-ORC75's one-time-token design — **Q-ORC49**.
6. Pin `AIAssistantVersion` on every call. Edit the assistant as a draft (`promote_to_main:false`), try it on
   office phones, then promote. A prompt edit never changes live calls unseen.
7. `fallback_config.model` set (Telnyx's LLM fallback), primary a non-reasoning model at the lowest effort.
   Telnyx's own benchmark shows a reasoning model's p95 first word at 12.8 s.
8. Tool `timeout_ms` at the tool level (inside `webhook` it is "stored but not applied"), a filler line, and an
   instruction for what to say when the tool fails.
9. AMD `DetectionMode=PremiumCallScreening` (also detects iPhone Call Screening / Live Voicemail),
   `AsyncAmd=true`. The voicemail sentence has the name and call-back number.
10. Call `TimeLimit` ~120 s, assistant `user_idle_timeout_secs` ~20 s, one re-prompt on silence then end
    (practice: loops triple handle time [vendor]).
11. Noise: Telnyx noise suppression on (aicoustics recommended for STT), Flux end-of-turn and the interruption
    threshold tuned. Test with recorded cab noise (section E).

**C. Our side of every call**
12. Verify every request: POST over `timestamp|body`, GET over `timestamp|query` (proven in the test log).
13. Answer 200 at once. Dedupe on the event `id`. Order by `occurred_at`. Telnyx says events "can be concurrent,
    duplicated, delayed, or delivered out of order". Set `webhook_event_failover_url`.
14. After every call: strip `<…>` tags and reasoning from the transcript; scan it for opt-out words and write the
    opt-out on a match (the tool is the fast path, the scan the guarantee); map the outcome; if not answered or
    not resolved → the problem goes back to its run (text/app/office), **never a redial loop**.

**D. Account guards**
15. Outbound voice profile: `daily_spend_limit_enabled=true` with a daily cap (e.g. $5), a `concurrent_call_limit`
    (e.g. 3), US-only destinations (already US/CA). Auto-recharge per D-ORC95.
16. Register +1 877 503 0525 at FreeCallerRegistry.com (free; reaches the analytics behind T-Mobile, AT&T and
    Verizon). Read each call's CDR STIR/SHAKEN field and expect "A". Watch the answer rate — a sudden drop is the
    first sign of a "Spam Likely" label.

**E. Testing before any driver is called**
17. A scenario pack of ~25 scripted calls, each with a pass rule, run on office phones in Shadow (D-ORC59). The
    pack covers: a reason given (cold, mechanical, loading); no reason; "stop calling" (said early, mid-sentence,
    and in other words: "don't call me", "take me off"); silence; one-word answers; "mhmm" while it talks; road or
    cab noise; a second voice in the background; voicemail; iPhone call screening; wrong person answering;
    Spanish speaker; a question it cannot answer; hang-up mid-call.
    Vendors advertise "hundreds" of scenarios **[vendor]**. For one narrow call, 25 that each must pass is the
    honest size. Every production failure becomes scenario 26, 27, ….
18. Re-run the pack after any prompt, model or voice change (pinned versions make this possible).

**F. Watching it live**
19. First two weeks: a person reads **every** transcript. After that: every flagged call + ~10% (practice: 10–15%).
    The identification line and the opt-out handling are checked automatically on 100%.
20. Per-day numbers on the existing daily email (no new page): calls, answered, resolved on the call, opt-outs
    captured, tool failures, voicemails, cost. Alert when the answer rate drops or tool failures appear.

## Open questions added (next free: Q-ORC49)

- **Q-ORC49. Facts in the call request instead of a webhook?** (a) Send the problem's facts in
  `AIAssistantDynamicVariables` when we dial (recommended). It cannot time out, and Telnyx receives the same facts
  either way. (b) Keep D-ORC75's one-time-token webhook. It keeps facts off the dial request, but a slow answer
  means a call with blank facts.
- **Q-ORC50. If Telnyx's live transcript is redacted with retention off.** (a) Keep Telnyx-side text retention,
  never audio (recommended only if the check fails: without a transcript the opt-out scan and the summary are
  blind). (b) No transcript — rely on the tool alone for opt-outs.

## What is NOT changed by this research

The rung order, consent design, quiet hours, ≤ 1 call per problem, no audio, and "AI picks, harness bounds" all
match what working deployments do. The research adds guards; it does not reverse a ruling.

## Sources

Production practice: Twilio latency guide https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents ·
Hamming ASR failure modes https://hamming.ai/blog/7-voice-agent-asr-failure-modes-in-production [vendor] ·
Coval latency measurement https://www.coval.ai/blog/how-to-measure-voice-ai-latency-the-complete-guide/ [vendor] ·
AMD accuracy (77k calls) https://arxiv.org/html/2604.09675v1 · ElevenLabs post-LLM normalisation https://elevenlabs.io/docs/eleven-agents/best-practices/prompting-guide ·
QA sampling https://www.voxtell.ai/blog/how-to-qa-ai-voice-agent-call-review-guardrails [vendor].
Trucking: Hirschbach https://hirschbach.com/blog/augment-ai-freight-operations · TT News "AI takes the call" https://www.ttnews.com/articles/ai-takes-call-2026 ·
PS Logistics / Hyperscale https://www.pslogistics.com/ps-transportation-partners-with-hyperscale-systems-to-eliminate-driver-hold-times-with-vic-a-breakthrough-digital-driver-assistant/ ·
Samsara Agent Studio https://www.samsara.com/company/news/press-releases/agent-studio ·
Trimble Insight panel https://finance.yahoo.com/technology/ai/articles/ai-buzz-trucking-justified-trimble-214003818.html ·
TruckersReport https://www.thetruckersreport.com/truckingindustryforum/threads/broker-calls-and-texts.2007106/.
Rules: 47 CFR 64.1200 https://www.law.cornell.edu/cfr/text/47/64.1200 · FCC 26-67 https://www.nixonpeabody.com/insights/alerts/2026/10/07/fcc-scraps-revoke-all-and-lets-businesses-pick-how-consumers-opt-out ·
Texas SB 140 https://www.orrick.com/en/Insights/2025/08/Navigating-Changes-to-Texas-Telemarketing-Law · California AB 2905 https://leginfo.legislature.ca.gov/faces/billNavClient.xhtml?bill_id=202320240AB2905 ·
720 ILCS 5/14-2 https://www.ilga.gov/ftp/ILCS/Ch%200720/Act%200005/072000050K14-2.html · BIPA voiceprint suits https://www.lewisrice.com/publications/ai-transcription-tools-give-rise-to-bipa-claims ·
49 CFR 392.82 https://www.law.cornell.edu/cfr/text/49/392.82 · Free Caller Registry https://freecallerregistry.com/fcr/.
Telnyx: webhooks https://developers.telnyx.com/development/api-fundamentals/webhooks/receiving-webhooks · dynamic variables https://developers.telnyx.com/docs/inference/ai-assistants/dynamic-variables ·
assistant API https://developers.telnyx.com/api-reference/assistants/create-an-assistant · versions https://developers.telnyx.com/docs/inference/ai-assistants/version-testing-traffic-distribution ·
dial limit https://developers.telnyx.com/docs/voice/programmable-voice/dials-per-second-limit · outbound voice profile https://developers.telnyx.com/api-reference/outbound-voice-profiles/create-an-outbound-voice-profile ·
AMD https://developers.telnyx.com/docs/voice/programmable-voice/answering-machine-detection · Number Reputation (local only) https://developers.telnyx.com/docs/branded-calling/number-reputation ·
voice model latency https://developers.telnyx.com/docs/agents/voice · status https://status.telnyx.com/history.

## Appendix — D-ORC95 for the owner to run (billing; Claude Code may not make it)

```
! K=$(node -e 'console.log(require(process.env.HOME+"/Library/Preferences/telnyx-cli-nodejs/config.json").profiles.default.apiKey)'); curl -s -X PATCH https://api.telnyx.com/v2/payment/auto_recharge_prefs -H "Authorization: Bearer $K" -H 'content-type: application/json' -d '{"enabled":true,"threshold_amount":"25.00","recharge_amount":"100.00"}'
```
