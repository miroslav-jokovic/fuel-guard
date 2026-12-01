<script setup lang="ts">
import { computed } from "vue";
import { ALERT_TEXT_QUIET_DEFAULT, DRIVER_TEXT_CONSENT, IDLE_TEXT_MAX_PER_DRIVER_DAY, SMS_STOP_KEYWORDS, alertTextClock, alertTextHelpReply, driverTextHelpReply, driverTextVerbalScript, smsHelpReply } from "@silvicom/shared";
import LegalDocument from "@/features/legal/LegalDocument.vue";
import LegalSection from "@/features/legal/LegalSection.vue";
import { COMPANY_ADDRESS, COMPANY_NAME, PRODUCT_NAME, supportEmail } from "@/features/legal/legalMeta";
import { SMS_DRIVER_TEXTS_ANCHOR, SMS_PRIVACY_PATH, SMS_STAFF_ALERTS_ANCHOR } from "@/lib/legalPaths";

/**
 * The text-message programme's terms (SMS-OPT-IN-PLAN SMS3, D-SMS4). Public, unauthenticated,
 * indexable — the "Terms" URL a toll-free verification names and the opt-in card links to.
 *
 * ── WHAT A REVIEWER LOOKS FOR, IN THE ORDER THEY LOOK ─────────────────────────────────────────
 * Built from the carrier checklist as it stood on 2026-09-25 (toll-free verification made Terms and
 * Privacy URLs required fields on 2026-09-15): the programme name, what the messages are, how
 * somebody opts in, that it is optional, the frequency, "message and data rates may apply", STOP,
 * HELP with a real support contact, that carriers are not liable, and a link to the privacy policy.
 * Each has its own heading, so a reviewer and an applicant both find theirs without reading the rest.
 *
 * ── THE KEYWORDS AND THE HELP ANSWER ARE READ, NOT RETYPED ─────────────────────────────────────
 * `SMS_STOP_KEYWORDS` is the list the inbound webhook honours and `smsHelpReply` is the function it
 * answers with. Printing them from the shared contract means this page cannot promise a word the
 * webhook ignores or misquote the reply a person will actually receive.
 *
 * "On their own" is `isStopMessage`'s rule since C2d2 (G-2): CANCEL, END and QUIT count only as the
 * whole message, the rest anywhere — which is why "please stop texting me" is still promised.
 *
 * ── THREE WAYS IN, EACH ONE THE CODE HAS (2026-11-22, APPLY-PAGE-PLAN) ──────────────────────────
 * Until 2026-11-22 the page named one way to agree — the box on the private application page — and two were
 * live or built beside it: the recruiter's attestation that an applicant asked to be texted their link
 * (`SMS_OFFICE_INVITE_ATTESTATION`, D-SMS11, since 2026-10-20) and the careers page's box (`SMS_APPLY_PAGE_CONSENT`,
 * AP2). A careers-page lead has no application page and no email by right, so "every message is also sent by
 * email" and "turn texts off on your application page" are now said only of the page that has them. What the
 * messages are about is the union of the two boxes' own words, so neither box promises a message the terms
 * do not name. STOP reaches every live consent on the number, a lead's included (`honourStop`, by number).
 *
 * ── DRIVER TEXTS, A THIRD PROGRAMME ON A THIRD NUMBER (2026-11-28, D-TR19) ────────────────────
 * Safety-training links to a carrier's own drivers and to people its office names, from the driver-operations
 * number. The way in is the office's recorded word that the person agreed (`DRIVER_TEXT_CONSENT`, printed here
 * as the office sees it), and the HELP answer is `driverTextHelpReply`, read like the other two.
 *
 * ⚠ It does NOT promise a confirmation text after STOP. `handleInboundSms` sends none, and whether
 * the toll-free network sends its own is unmeasured (SMS-OPT-IN-PLAN §7, 2026-09-25).
 */
const email = computed(() => supportEmail());
const stopWords = SMS_STOP_KEYWORDS.map((k) => k.toUpperCase());
// The host this page is served from is the host the webhook's reply names — `WEB_APP_URL` there.
const helpReply = computed(() => smsHelpReply(typeof window === "undefined" ? "" : window.location.host));

/**
 * ── THE SECOND PROGRAMME: WORK ALERTS TO OFFICE STAFF (HOME-TIME HT6, 2026-11-13) ─────────────────
 * A different number, a different audience and a different consent (a code typed back under My alerts),
 * so it has a section of its own rather than sentences mixed into the applicant ones — the reviewer of
 * each number's verification must find that number's programme whole. Its HELP answer and its default
 * quiet hours are read from `alertTexts.ts`, for the reason the applicant ones are.
 */
const alertHelpReply = computed(() => alertTextHelpReply(typeof window === "undefined" ? "" : window.location.host));
const driverHelpReply = computed(() => driverTextHelpReply(typeof window === "undefined" ? "" : window.location.host));
const driverScript = computed(() => driverTextVerbalScript(COMPANY_NAME, typeof window === "undefined" ? "" : window.location.host));
const alertQuiet = `${alertTextClock(ALERT_TEXT_QUIET_DEFAULT.startMin)} to ${alertTextClock(ALERT_TEXT_QUIET_DEFAULT.endMin)}`;
</script>

<template>
  <LegalDocument
    title="Text message terms"
    summary="The Silvicom 360 driver application text messages: what they are, how often they come, what they cost, and how to stop them."
  >
    <LegalSection id="programme" title="The programme">
      <p>
        <span class="text-ink">Silvicom 360 driver application texts</span> are sent by
        {{ COMPANY_NAME }} for the trucking company you applied to, which is named at the start of every
        message. They are transactional messages about your own job application only: application
        links, such as a link to fill in your driver application; a reminder if you have not finished a
        step; interview and orientation scheduling; and updates on your application's status, such as
        its approval. We do not send marketing or promotional messages in this programme, and no
        third-party content.
      </p>
    </LegalSection>

    <LegalSection id="opt-in" title="How you sign up, and that it is optional">
      <p>You receive these texts only if you agree to them in one of these ways:</p>
      <ul class="list-disc space-y-1.5 pl-5">
        <li>
          you tick the text-message box on a trucking company's careers page when you apply for a job
          there, below the mobile number you entered;
        </li>
        <li>you tick the text-message box on your private driver application page, and enter your mobile number;</li>
        <li>
          you ask the trucking company's recruiter to text you your application link; the recruiter
          records that you asked, and the first text says how to stop.
        </li>
      </ul>
      <p>A box is never ticked for you.</p>
      <p>
        Agreeing is optional. It is not a condition of applying, of being considered for a job, or of
        employment, and saying no changes nothing about your application: the trucking company can still
        reach you by phone or email. If you have a private application page, every message about it is
        also sent by email, and the page always shows where things stand.
      </p>
    </LegalSection>

    <LegalSection id="frequency" title="How often">
      <p>
        Message frequency varies. You receive a text only when something about your application changes
        or needs you, which for most applicants is a few messages in total. We text only between 9 a.m.
        and 8 p.m. where you live, judged from the state you gave us, or during hours that are daytime in
        every US time zone when we do not know it. A message due at night waits for that window. A
        message carrying your application link is not sent late: that link is already in your email and
        on your application page.
      </p>
    </LegalSection>

    <LegalSection id="cost" title="Cost">
      <p>
        Message and data rates may apply, according to your mobile plan. {{ COMPANY_NAME }} does not
        charge for these texts.
      </p>
    </LegalSection>

    <LegalSection id="stop" title="How to stop">
      <p>
        Reply <span class="font-semibold text-ink">STOP</span> to any message at any time. These words
        also work when sent on their own: {{ stopWords.join(", ") }}. So does a plain request such as
        "please stop texting me".
        You can also ask the office of the trucking company you applied to, and, if you have a private
        application page, turn texts off there.
      </p>
      <p>
        Stopping takes effect straight away, for every text in this programme that company sends to that
        number, and for
        every other number you gave for the same driver application. To start again after replying STOP,
        reply <span class="font-semibold text-ink">START</span>, then agree again: on your application
        page, or by ticking the box the next time you apply. If you turned texts off on your application
        page, turn them back on there.
      </p>
    </LegalSection>

    <LegalSection id="help" title="How to get help">
      <p>Reply <span class="font-semibold text-ink">HELP</span> to any message. The answer is:</p>
      <p class="rounded-surface bg-surface-muted p-3">{{ helpReply }}</p>
      <p v-if="email">
        You can also email
        <a :href="`mailto:${email}`" class="text-link hover:text-link-hover">{{ email }}</a>, or contact
        the office of the trucking company you applied to.
      </p>
      <p v-else>You can also contact the office of the trucking company you applied to.</p>
    </LegalSection>

    <LegalSection id="delivery" title="Delivery">
      <p>
        Mobile carriers are not liable for delayed or undelivered messages. If a text about your private
        application page does not arrive, your email and that page carry the same information.
      </p>
    </LegalSection>

    <LegalSection id="privacy" title="Your mobile number">
      <p>
        We do not sell your mobile number or share it with third parties or affiliates for their
        marketing or promotional purposes. Your text-message opt-in and consent are not shared with any
        third party. What we keep, and why, is in the
        <RouterLink :to="SMS_PRIVACY_PATH" class="text-link hover:text-link-hover">privacy policy</RouterLink>.
      </p>
    </LegalSection>

    <LegalSection :id="SMS_STAFF_ALERTS_ANCHOR" title="Work alert texts for office staff">
      <p>
        <span class="text-ink">Silvicom 360 work alerts</span> are a separate programme, sent from a
        separate number, to people who work in the office of a trucking company that uses
        {{ PRODUCT_NAME }}. They are operational alerts about that company's own trucks and drivers, for
        example that a driver is past the day they were due back from home. Applicants and drivers do
        not receive them. They are not marketing, and carry no third-party content.
      </p>
      <p>
        You receive them only if you sign in, open My alerts, enter your own mobile number, agree to the
        text shown there, and type back the 6-digit code we text to that number. Agreeing is optional and
        is not a condition of your work: every alert is also shown in {{ PRODUCT_NAME }} and can be sent
        by email.
      </p>
      <p>
        Message frequency varies with what happens in your fleet. Texts are held overnight, from
        {{ alertQuiet }} on your company's clock unless your company set other hours, and sent in the
        morning. Message and data rates may apply. Mobile carriers are not liable for delayed or
        undelivered messages.
      </p>
      <p>
        Reply <span class="font-semibold text-ink">STOP</span> to any work alert to end them, or switch
        them off under My alerts. Reply <span class="font-semibold text-ink">START</span> to that number
        to turn them back on. Reply <span class="font-semibold text-ink">HELP</span> for help; the answer
        is:
      </p>
      <p class="rounded-surface bg-surface-muted p-3">{{ alertHelpReply }}</p>
      <p>
        We do not sell your mobile number or share it, or your consent to these texts, with third parties
        or affiliates for their marketing or promotional purposes.
      </p>
    </LegalSection>

    <LegalSection :id="SMS_DRIVER_TEXTS_ANCHOR" title="Texts to drivers: safety training and work notices">
      <p>
        <span class="text-ink">Silvicom 360 texts for drivers</span> are a separate programme, sent from a
        separate number, to the drivers of a trucking company that uses {{ PRODUCT_NAME }} and to people
        that company asks to take its training. They carry a private link to the person's own safety
        training videos, and notices about their work for that company, such as a reminder to turn the
        engine off when their truck is parked and idling. They are not marketing, and carry no third-party
        content.
      </p>
      <p>
        You receive them only after you tell the company's office, by phone or in person, that you agree
        to get them at your number. Before the first text, the office member reads you this script, word
        for word:
      </p>
      <p class="rounded-surface bg-surface-muted p-3" data-test="driver-texts-script">{{ driverScript }}</p>
      <p>
        Only if you say yes does the office member confirm it in our software, in these words, and we keep
        who confirmed it and when: "{{ DRIVER_TEXT_CONSENT.text }}" Agreeing is optional and is not a
        condition of your work: the office can send a training link by email or give it to you another way.
      </p>
      <p>
        Message frequency varies: a training link when training is sent to you, and an idle-engine reminder when your parked truck idles, at most {{ IDLE_TEXT_MAX_PER_DRIVER_DAY }} reminders a day. We text
        between 9 am and 8 pm on the company's clock. Message and data rates may apply. Mobile carriers are
        not liable for delayed or undelivered messages.
      </p>
      <p>
        Reply <span class="font-semibold text-ink">STOP</span> to any of these texts to end them; the
        office cannot turn them back on for you. Reply <span class="font-semibold text-ink">START</span> to
        that number to turn them back on. Reply <span class="font-semibold text-ink">HELP</span> for help;
        the answer is:
      </p>
      <p class="rounded-surface bg-surface-muted p-3">{{ driverHelpReply }}</p>
      <p>
        We do not sell your mobile number or share it, or your consent to these texts, with third parties
        or affiliates for their marketing or promotional purposes.
      </p>
    </LegalSection>

    <LegalSection id="who-we-are" title="Who we are">
      <p>
        {{ COMPANY_NAME }}, {{ COMPANY_ADDRESS }}. {{ PRODUCT_NAME }} is our driver
        compliance software. These terms cover its driver application text messages and, in their own
        sections above, its work alert texts to office staff and its texts to drivers.
      </p>
    </LegalSection>
  </LegalDocument>
</template>
