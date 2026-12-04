# 2026-12-04 — ORC-V1 test calls: the Telnyx AI call works end to end (D-ORC91)

Step: the Telnyx test call ruled by D-ORC91 (Q-ORC47 → (a)), lane V. Docs-only PR, no migration, no product code.
V1's real code still waits for W1's contract and CN0's calls grant (D-ORC75). Follows `2026-12-04-ORC-V0.md`.

## Answer for Miki (plain words)

**Yes — the AI phone call works.** It rang, introduced itself as "an automated assistant calling from Silvi-com
Inc", told the driver which truck was idling, where, and for how long, and asked whether there was a reason.
When there was no reason, it explained briefly that we are trying to save fuel and asked the driver to shut the
engine off. When told "stop calling", it recorded the opt-out with us *first*, said it would not call again, and
hung up. On a voicemail it left one fixed sentence ("please call the Silvicom office back") and nothing else.
Nothing was recorded. Every message Telnyx sent us carried a valid signature. A call costs **6–13 cents**.
Funding (Q-ORC39, D-ORC90) is now yours to rule. **Caller ID still shows only a number** (see below) — that needs
your choice.

## What was run

| | |
|---|---|
| Calls | 9, all on 2026-12-04 between 16:10 and 16:52 UTC. 7 to the owner's mobile; 1 each to two managers' mobiles. The owner widened D-ORC91's "one call to an office phone" during the test, and each manager agreed to an AI test call before being dialled (an AI voice is an "artificial voice" under the TCPA, FCC 24-17). No driver was called. |
| Created in Telnyx (each shown to the owner first) | TeXML app `silvicom-ai-call-test` (3107589861603804692, outbound via the existing "Default" profile, US/CA only); +1 877 503 0525 attached to it — the **owner** made this change, because Claude Code's permission check refused it as an account change; insight group `silvicom-ai-call-test` (231ac832-…) holding Telnyx's built-in "Summary"; assistant `Silvicom idle check (test)` (assistant-9e44ffd3-…). All four are kept for V1 (owner ruling). Texting on the number is unchanged (messaging profile 4001a224 untouched). |
| Receiver | A throwaway local server (not in the repo) behind a temporary Cloudflare quick tunnel. Every request was verified with production's own `apps/api/src/lib/telnyxSignature.ts`. Only test facts were served: "test truck 000", "the Silvicom yard", 25 minutes. |
| Cleanup (done) | Tunnel and receiver stopped. The app's `voice_url`/`status_callback`, the insight group webhook, and the assistant's facts and tool URLs now point at the planned production route `https://360.silvicominc.com/api/webhooks/voice/*`, which does not exist yet. A call placed today would get no facts, and the assistant is told to apologise and hang up in that case. Retention is back OFF; recording is OFF. |
| Spend | Balance $19.68 → **$19.02** ($0.66 for 9 calls). |

## V0's two open points — both answered

1. **Webhook-tool requests are signed: YES.** The `record_opt_out` request arrived with `telnyx-signature-ed25519` and `telnyx-timestamp`, and it verified with `verifyTelnyxSignature`. The body is the flat tool arguments (`{"what_they_said":"Stop calling."}`), and the request carries `x-telnyx-call-control-id` and `user-agent: ai_assistants`. In total Telnyx sent **95 requests, and all 95 carry valid signatures**:
   - 86 are POSTs, signed over `timestamp|rawBody`.
   - 9 are the TeXML app's `voice_url` **GET**s (the answering-machine result). For these the signature covers `timestamp|<query string>` — tested against our verifier, the empty body fails and the query string verifies. V1's route must verify a GET over its query string. Never skip the check on GETs.
2. **A summary with retention off: NOT dependable, so it is not used.**
   - With `privacy_settings.data_retention: false`, call 1 produced no summary (`ConversationInsights=[]`), and call 2's summary was wrong ("the call ended immediately" — it lasted 47 s).
   - Retention off also blanks the transcript Telnyx sends us (`Messages="<REDACTED>"` in `conversation_ended`), so with it off we cannot see what the AI said or why.
   - With retention on (calls 3–9), the full transcript arrived in `conversation_ended` (with `conversation_ended_full_history: true`), tool calls included.
   - **Recommendation for V1 (a question for the owner, not decided here):** do not use Telnyx's summary. Keep `data_retention: false` by default. Take the transcript from the live `call.ai_gather.message_history_updated` stream (`send_message_history_updates: true`), which Telnyx sends while the call runs. Our own model writes the summary into `communication_events`. This needs one live check in V1 that the stream is not redacted when retention is off. If it is redacted, the choice is Telnyx-side text retention (no audio) versus no transcript — the owner's call.

## Real cost per call (Telnyx `analyzed` events)

| Call | Total | Parts |
|---|---|---|
| Kimi-K2.6 calls (1–2) | $0.0635 | AI voice $0.05 · premium AMD $0.0065 · call control $0.002 · trunk $0.005 · model $0 |
| Haiku 4.5 calls | $0.071–0.076 | the same + ~$0.01 model |
| Longest call (2 billed minutes) | $0.1285 | billed in 60-second steps |

So a call costs **6–13 ¢**; the V0 estimate (~$0.064/min + $0.0065) holds. 100 calls/month ≈ $7–13.

## What changed in the assistant during the test (each from what the owner heard)

| Heard on the call | Cause | Fix (live on the kept assistant) |
|---|---|---|
| Talks too fast; "Silvicom" said differently each time | Telnyx "Bayan" voice, no speed control | Telnyx **Ultra** voice (Brent, "Steady Conversationalist"), `voice_speed: 0.9`, `expressive_mode`. The name is spelled "Silvi-com" in everything spoken, including the facts. |
| Call 2 went silent after the first question | Kimi-K2.6 stalled (no tool request, no reply) | Model → `anthropic/claude-haiku-4-5` (Telnyx-native, no key) |
| The intro was over before anyone listened | The greeting played on connect, before "Hello?" | `greeting: ""` (the assistant waits for the person). Its first words are always "Hello, this is an automated assistant calling from Silvi-com Inc." |
| "I'm ready" said by itself | A carrier's "forwarded to voicemail" recording was heard as speech | Instruction: ignore recorded messages; no filler |
| A "mhmm" cut it off; the reply echoed the driver's "no" | `start_speaking_plan` waited 0.1 s on any sound | `wait_seconds 0.6`, mid-sentence 1.2 s, `interrupt_prediction_threshold 0.6`. Back-channel sounds are not interruptions. Never repeat the driver's answer. |
| `<thinking>. The driver said "No" - meaning` in the transcript | Haiku 4.5 wrote its reasoning into the reply | Instruction: speak only words for the driver, never tags. **V1 must also strip `<…>` on our side** — a prompt alone is not a guarantee. |
| Abrupt "please shut it off" | Fixed wording | Short and warm, in its own words: "We're trying to cut down on fuel burned while trucks sit idle, so when the engine doesn't need to run, please shut it off…" |
| Voicemail said "calling for Silvi-com" | Old fixed sentence | "This is an automated assistant calling from Silvi-com Inc. Please call the Silvi-com office back. Thank you." |

The final call (9) ran clean: intro after "Hello?", the question, the fuel-saving close, and hang-up. No echo, no
leaked reasoning, no silence.

## What V1 must carry from this (adds to D-ORC75 and the V0 log)

1. **Opt-out without the model.** The tool fired correctly once in one try (call 5). It was not exercised on calls where the owner never said it, so its reliability is one sample. V1 must also scan every transcript after the call for opt-out words and write `driver_message_optouts` on a match (D-ORC73: unclear = stop). The tool is the fast path; the scan is the guarantee.
2. **Strip reasoning and tags** from anything stored or shown, and count it as a defect signal.
3. **Signature on GETs** — over the query string (above).
4. **Outcome mapping seen live:**
   - `AnsweredBy=human | machine_start` → answered / voicemail.
   - `CallStatus` = `completed`, with `HangupSource` (`caller` = our assistant hung up).
   - A call with no answer before voicemail took 21 s of ringing.
   - V0's open `canceled`/`failed` mapping still stands.
5. **Voicemail detection timing.** With `MachineDetection=Enable` the fixed sentence starts at once, and may play over the greeting before the beep. `DetectMessageEnd` (wait for the beep) was set but **not yet observed**, because that call was answered. Prove it in V1's Shadow.
6. **The call's identity** comes from `x-telnyx-call-control-id` on tool requests and `call_control_id` in `assistant.initialization`. The one-time facts token (D-ORC75) keys on these.
7. **Model choice.** Haiku 4.5 on Telnyx's native list works with no key. The owner asked about our own Haiku 5.5. It is possible through Telnyx's `external_llm` and Anthropic's OpenAI-compatible endpoint (`https://api.anthropic.com/v1/`). But Anthropic calls that layer test-grade, our key would sit in Telnyx, and thinking depth cannot be lowered through it (latency on a phone call). Recommendation: stay on Haiku 4.5 until one measured test call on 5.5 (separate key with a spend cap, pasted into Telnyx by the owner) shows equal latency.

## Caller ID — owner's choice still open

Toll-free numbers carry no caller name (CNAM). The `CallerId: "Silvicom"` display name we sent was not shown on the
owner's phone. Options put to the owner:

- (a) drivers save the number as "Silvicom Inc" from the consent portal or first text — free, always works; **recommended**.
- (b) a local number for calls with CNAM "SILVICOM INC" — ~$1/month, often not shown on mobiles; calls would come from a different number than texts. Recommended only as a ~$1 measured test.
- (c) Telnyx Branded Calling — $50 + $50/month + up to $0.075 per call (more than the call itself). Toll-free eligibility not stated.

## Found for other lanes / process (named, not fixed)

- **Cloudflare quick tunnels refuse with 429** after a dozen creations a day from the office IP. A test receiver should use a named tunnel (free account), or better V1's real route. One stray diagnostic request also created an unused quick tunnel (harmless; it expires).
- Q-ORC40 still stands: `apps/api/.env`'s `TELNYX_API_KEY` returns 401; the CLI key works.

## Sources

- Telnyx assistant settings (`greeting` empty = wait for the user; `interruption_settings`, `voice_settings`) — https://developers.telnyx.com/api-reference/assistants/create-an-assistant
- Start-speaking plan — https://telnyx.com/release-notes/voice-ai-start-speaking-plan-release
- Insight groups (webhook signed; `conversation_insight_result`) — https://developers.telnyx.com/docs/inference/ai-insights/insight-groups
- Toll-free numbers and CNAM — https://support.telnyx.com/en/articles/1130720-caller-id-outbound-vs-cnam · Branded Calling pricing — https://telnyx.com/pricing/branded-calling
- Anthropic OpenAI SDK compatibility (test-grade, limitations) — https://platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk
