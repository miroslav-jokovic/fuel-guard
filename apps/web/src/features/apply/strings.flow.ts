import { APPLY_PACKET_COPY } from "./strings.packet";
import { sentenceCase } from "./sentenceCase";

/**
 * The words the applicant reads OUTSIDE the form itself (F4).
 *
 * ── WHY THIS IS A SECOND FILE AND NOT A SECOND OPINION ────────────────────────────────────────
 * Split out of `strings.ts` on 2026-09-11 when that file reached the 500-line budget, and along the
 * one seam this copy actually has: everything left there is a QUESTION the form asks, and everything
 * here is the CEREMONY around it — consenting, signing the six authorizations, handing the
 * application to the office, coming back to certify it, and every screen that is not a form at all.
 *
 * ⚠ It is spread into `APPLY_COPY` and reached through that, never imported directly by a component.
 * One object is what lets `strings.test.ts` walk every string an applicant can read — the gate that
 * keeps CFR citations off a driver's phone — and a second entry point would be a second place for a
 * citation to hide.
 */
export const APPLY_FLOW_COPY = {
  /**
   * The first visit ends by handing the application over, not by signing it (F4, D-AX11).
   *
   * §391.21(b)(12) has the applicant swear that every entry is true and complete. Once the office can
   * correct an entry — which is the whole point of the review — a certification taken beforehand
   * certifies a document that no longer exists. So the driver sends it, the carrier reads it, and the
   * signature is asked for on the document as it finally stands.
   */
  /**
   * The end of the FIRST visit since AF4 (plan §3.1 row 5): permissions in, application not sent.
   *
   * ⚠ It says the link will CHANGE, and that is not optional. Sending the application rotates the
   * token (0365, 0232's reasoning), so the link on screen right now stops working the moment the
   * office sends the form. A driver who bookmarked it and came back would meet "not valid" with no
   * idea why — so the promise here is "we will send you a new link", never "keep this one".
   */
  permissionsReceived: {
    heading: "We have your permissions",
    body: (carrier: string): string =>
      `Thank you. ${sentenceCase(carrier)} will check your driving record and safety history, then send you the application itself.`,
    note: "Nothing more to do for now. We will email you a new link for the application — this one will stop working when it arrives.",
  },

  /**
   * AS-3 (D-AS9): a link the office sent for chosen parts only. The photos screen ends with a press, because
   * the list is optional and has no end of its own; "done" ends the visit, never the upload — each photo is
   * already sent. The last screen says what happened, then what comes next, and promises no new link the
   * office may never send.
   */
  partsLink: {
    photosHeading: (carrier: string): string => `Photos for ${carrier}`,
    photosIntro: "Photograph the documents you have with you. Each photo is sent as soon as you confirm it.",
    photosDone: "I'm done",
    doneHeading: "That's everything for now",
    doneBody: (carrier: string): string => `Thank you. ${sentenceCase(carrier)} has what it asked you for on this link.`,
    doneNote: "Nothing more to do. If the carrier needs anything else, they will contact you.",
  },

  /**
   * F5 (0607): the office sent a question back. In place of the wait screen while one is open.
   * ⚠ "question" and not "problem": most of these are a date or a name the office could not read.
   */
  askAgain: {
    heading: (carrier: string, n: number): string =>
      n === 1 ? `${sentenceCase(carrier)} has a question for you` : `${sentenceCase(carrier)} has ${n} questions for you`,
    intro: (carrier: string): string =>
      `${sentenceCase(carrier)} is reading your application and needs this from you before they can go on. Open each one, check your answer, and send it back.`,
    about: "About",
    open: "Open my answer",
    openAgain: "Open it again",
    send: "Send my answer",
    sending: "Sending…",
    failed: "That did not send. Check your signal and try again. Nothing you typed is lost.",
    asked: (carrier: string): string => `${sentenceCase(carrier)} asked`,
    done: "Done — back to the question",
  },
  handoff: {
    send: (carrier: string): string => `Send it to ${carrier}`,
    sending: "Sending…",
    failed: "That did not send. Check your signal and try again — nothing you typed is lost.",
    /** The answers could not be saved, so nothing was handed over (`useApplicationDraft.settle`). */
    notSaved: "Your last answers could not be saved, so nothing was sent. Check your signal and press Send again — they are still on this page.",
    waitingHeading: "They have your application",
    waitingBody: (carrier: string): string =>
      `${sentenceCase(carrier)} is reading it now. When they are done, they will contact you about coming to their office, where you sign it.`,
    /**
     * ⚠ It promises an email SINCE Q-AX4 SHIPPED, and the promise is why nothing about the approval
     * ROTATES the token. `notifyApplicationApproved` sends from the approval itself. The applicant is
     * being told to keep a link; a notice that replaced it would make this line false at the exact
     * moment the applicant acts on it.
     *
     * ⚠ **The approval email DOES carry a link now (A5b, D-AX15, 2026-09-18), and this sentence is
     * still true word for word.** 0345 gave the invitation a second hash, so approval mints a new
     * token beside the first rather than over it, and `resolveInvitation` accepts either. Two doors,
     * one application. ⚠ Whoever edits this line next owes the same test: it may promise that the
     * link still works only for as long as nothing rotates `token_hash`.
     *
     * It stayed silent until then on purpose: this page promised something it could not deliver once
     * already (A1's "you will be asked to sign", made on a link the page had just closed).
     *
     * ⚠ **AF5 (D-AF3) made "it is where you will sign" false, so it is gone.** Signing happens in the
     * office, on a sign link the office opens at the desk (0369); this link will show the applicant
     * that they are approved, and nothing on it needs doing until they come in.
     */
    waitingNote:
      "Nothing more to do for the moment. We will email you when they are done — this link will show "
      + "you where things stand.",
  },

  /**
   * Approved, and signing not yet opened (AF5, plan §3.1 row 9).
   *
   * ⚠ "Approved" is the office having READ the application, not a hire: the road test and orientation
   * are still ahead. The screen says where the signing happens and who moves next, and promises no
   * date — the carrier arranges the visit, and a date this page invented would be a promise nobody
   * made.
   */
  signInOffice: {
    heading: "Your application is approved",
    body: (carrier: string): string =>
      `${sentenceCase(carrier)} has read your application. You sign it in their office, on the same visit as your road test and orientation — they will contact you about coming in, and send a link to your phone while you are there.`,
    note: "Nothing more to do on this link for now. Nothing you filled in has been lost.",
  },

  /**
   * The second visit: the document as it now stands, and the signature (F4, D-AX12).
   *
   * ⚠ The changes the office made are shown BEFORE the certification and not after it. A driver
   * certifying that every entry is true has to be able to see the entries somebody else changed —
   * this is the screen where that obligation is discharged, or it is not discharged anywhere.
   */
  signOff: {
    /**
     * Page 21, the seven-day work statement (Q-AM4): given here, at signing — the office may already
     * have filled it in, "most of the time … all zeros". Plain words; no regulation is named (D-UI9).
     */
    sevenDay: {
      heading: "Your last seven days",
      intro: "The hours you were on duty — driving or working — on each of the seven days before today. Put 0 for a day you did not work.",
      day: (label: string): string => `Hours on ${label}`,
      relieved: "When were you last off duty?",
      relievedHint: "The date and time you last finished work.",
      total: (hours: string): string => `Total: ${hours} hours`,
      missingHours: "Fill in all seven days — 0 for a day you did not work.",
      missingRelieved: "Give the date and time you were last off duty.",
    },
    heading: "Ready for your signature",
    intro: (carrier: string): string =>
      `${sentenceCase(carrier)} has read your application. Check it once more and sign it — this is the version that goes in your file.`,
    changedHeading: "What the carrier changed",
    changedIntro:
      "They corrected these while checking your application. Read them before you sign — if any of them is wrong, tell them before you do.",
    changedNothing: "They did not change any of your answers.",
    was: "You put",
    now: "It now says",
    blank: "nothing",
    /** F3 (Q-AM13): a replace-only answer (the drug-test gender) — said, never shown, on a screen others may see. */
    replaced: "They replaced this answer with the one you gave them. It is not shown here.",
    /** F3 (Q-AM13): the office's reason for changing one of your own answers. */
    because: "Why they changed it",
    /** E2: a correction to a row the carrier later removed — said, so the label does not point at another row. */
    removedLater: "they removed it later",
    /**
     * Q-AM3 (owner 2026-11-11): the SSN is asked in the form now and saved on its own, sealed (0589). It
     * is shown here too, so a driver who skipped it on "About you" can still give it before signing.
     */
    ssnNote:
      "Your Social Security number is saved apart from your other answers and locked. Only its last four digits are ever shown.",
    sign: "Sign and send it",
    signing: "Sending…",
    /**
     * F0 (APPLICATION-FIX-PLAN): filing's own rules run at this button, and until now their answer went
     * into a list only the FORM renders — so on this screen the button did nothing at all. By the second
     * visit the driver cannot change their answers (the office corrects them before signing, Q-AM2), so
     * this says who fixes it rather than offering a link to a screen that is no longer there.
     */
    blockedHeading: "This can't be sent yet",
    blockedIntro: (carrier: string): string =>
      `${sentenceCase(carrier)} needs to correct these on your application before you can send it. Call them, and open this link again once they have.`,
  },

  done: {
    heading: "Your application is in",
    body: (carrier: string): string =>
      `${sentenceCase(carrier)} has it, certified in your name. They will contact you about what happens next.`,
    reopen:
      "You can close this page. Your link still opens to this message, and it cannot be used to send a second application.",
    /**
     * X8/D-AX9. The 7001(c) consent promises a copy "at no charge" and, until now, the only way to
     * get one was to ask the carrier — which discharges the statute and is a long way below what
     * somebody who has ever used a commercial e-signature product expects.
     */
    download: "Download your copy",
    downloading: "Preparing your copy…",
    downloadNote:
      "Everything you filled in, everything you signed, and a record of when and how you signed it.",
    downloadFailed:
      "That did not open just now. Try again in a moment, or ask the carrier to send you a copy.",
    /**
     * RT4, §391.31(g): the carrier must give the person examined a copy of the certificate. The note
     * names the test date so a driver with two tests on file knows which one this is.
     */
    certificate: "Download your road test certificate",
    certificateDownloading: "Preparing your certificate…",
    certificateNote: (testedOn: string): string =>
      `From your road test on ${testedOn}. Keep it: it is your copy of the carrier's certificate.`,
    certificateFailed:
      "That did not open just now. Try again in a moment, or ask the carrier for a paper copy.",
  },

  dead: {
    heading: "This link is not valid",
    body: "It may have expired, or the carrier may have replaced it. Ask the carrier who invited you for a new one.",
    /**
     * Q-AW56 (e): the same dead link, on the device that finished Part 1 on it (`linkMemo.ts`). The
     * server never says "expired" — every dead link is one refusal (A1) — so this is shown only where
     * the device's own record says the link's time ran out after everything it asked for was done.
     * It names what the carrier holds, so the reader knows nothing of theirs was lost with the link.
     */
    finished: {
      heading: "This link has expired",
      body:
        "You finished everything this link asked of you, and the carrier has it: your details, your documents and your permissions. "
        + "There was nothing more for you to do here. The carrier will contact you about the next step; "
        + "if you have not heard from them, ask the person who invited you.",
    },
    /**
     * The same dead link, on the device that finished Part 1 on it, dead BEFORE its expiry
     * (`deadLinkWording`, 2026-10-21): the office's "Send application" or a re-send rotated it, and a
     * newer link is in the applicant's texts or email. A revoked link reads the same here — the device
     * cannot tell — so the body ends with the step that helps when there is no newer message.
     */
    replaced: {
      heading: "Open the newest link from the carrier",
      body:
        "This link stopped working because the carrier sent you a newer one, as they do when your application moves to its next part. "
        + "Open the most recent text or email from them and carry on there; nothing you already sent is lost. "
        + "If you cannot find a newer message, ask the person who invited you.",
    },
  },

  /**
   * The carrier has not published its final wording, so nothing can be signed and nothing can be
   * sent (2026-08-23).
   *
   * ── WHY THE FORM STAYS OPEN AND ONLY THE SEND IS STOPPED ──────────────────────────────────
   * The server refuses the submission while the wording is draft (`WORDING_NOT_FINAL`), and the first
   * instinct was to put a wall in front of the whole page. That would have overturned H5b, which
   * deliberately keeps the form usable while the ceremony cannot run — and it would have thrown away
   * something real: the link is a SESSION (D-APP1), autosave has never been gated, and a driver who
   * fills the form today finds it waiting the day the wording publishes.
   *
   * So the fact is told on the FIRST screen instead of discovered at the last, the Send button is
   * disabled rather than removed, and the read-only disclosure panel says what it costs.
   *
   * ⚠ **None of these blame the reader, and none of them promise a date.** It is a fact about the
   * carrier's paperwork; the only useful action the applicant has is to ask the person who invited
   * them, so that is the sentence.
   */
  notOpen: {
    banner: (carrier: string): string =>
      `${sentenceCase(carrier)} is still finalising the wording of the documents that go with this application, so it cannot be sent yet. Fill in what you can — everything you type is saved, and this link will still be here.`,
    cannotSend:
      "You cannot sign these yet, and the application cannot be sent until the carrier publishes the final wording. Ask the person who invited you when that will be.",
    sendLabel: "Not ready to send yet",
  },

  consent: {
    heading: "Before you start",
    intro: (carrier: string): string =>
      `${sentenceCase(carrier)} would like to send you this application, and take your signature on it, electronically. The law says you have to agree to that first — and that you have to be told the following before you do.`,
    /** 7001(c)(1)(C)(ii): the affirmation itself, given in the browser they just read it in. */
    action: "I agree — continue",
    working: "One moment…",
    draftNotice:
      "This carrier has not published its final wording yet, so there is nothing to agree to today. You can go straight on with your application.",
    failed: "That did not go through. Check your signal and try again.",
  },

  ...APPLY_PACKET_COPY,

  unlock: {
    heading: "Pick up where you left off",
    body: (carrier: string): string =>
      `You have already started this application for ${carrier}. Confirm your date of birth and your answers come back.`,
    label: "Your date of birth",
    /**
     * U2 (0604): offered on a phone only. "This is my phone" is the question — a driver borrowing
     * somebody's phone, or at the office's computer, should leave it or never sees it.
     */
    remember: "This is my phone. Don't ask me again on it.",
    opening: "Opening your application…",
    failed: "That does not match this application. Try again, or ask the carrier for a new link and start fresh.",
    /**
     * D-AW14, C3s3a: only a link the office SENT for signing counts wrong answers, so only it says how
     * many are left. "Ask them to send it again" rather than "a new link and start fresh": nothing is
     * lost, and the driver is in the office when it is sent.
     */
    attemptsLeft: (n: number): string =>
      `That does not match this application. ${n === 1 ? "One more wrong answer" : `${n} more wrong answers`} and this link stops working.`,
    lockedOut: (carrier: string): string =>
      `That date of birth did not match too many times, so this link has stopped working. Nothing you have done is lost — ask ${carrier} to send the signing link again.`,
    checking: "Checking…",
    action: "Continue",
    // F0b: when the date of birth on file will not match, a code in its place.
    codeOffer: "Your date of birth not working? We can send you a code instead.",
    codeByEmail: "Email me a code",
    codeByText: "Text me a code",
    codeSent: (to: string, minutes: number): string => `We sent a code to ${to}. It works for ${minutes} minutes.`,
    codeLabel: "The code from the message",
    codeAction: "Open my application",
    codeRefused: "That code does not match, or it has run out. Send a new one and use the newest.",
    codeHeld: {
      no_address: "We have no email for this application. Try a text, or ask the carrier.",
      mail_disabled: "Email is not working just now. Try a text, or ask the carrier.",
      no_consent: "You have not agreed to texts from us, so we can only email you a code.",
      consent_revoked: "You asked us to stop texting you, so we can only email you a code.",
      no_number: "We have no phone number to text. Email yourself a code instead.",
      suppressed: "This number has asked us to stop texting it. Email yourself a code instead.",
      quiet_hours: "It is too early or too late to text you. Email yourself a code instead.",
    },
    codeFailed: "The code could not be sent just now. Try again in a moment.",
    codeTooMany: "We have already sent a few codes. Use the newest one, or try again in an hour.",
  },
} as const;
