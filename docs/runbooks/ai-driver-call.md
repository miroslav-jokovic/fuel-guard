# How the automatic driver call works — for dispatch

One page for the people at the Follow-ups desk. Engineering details are in
`docs/plans/architecture/orchestrator-log/2026-12-04-ORC-V1-build.md`.

> **Today: test mode only.** Every call rings the office test phone (872-800-8639), never a driver. The number is
> fixed in the code, so no setting can point a call at a driver. Calling drivers is a later step that the owner has to
> approve.

## When does it call?

A call is the **third step**, and it happens only after the first two:

1. The app message and the text about the problem (today: a truck idling) have gone to the driver.
2. The driver did not reply.
3. Only then can the system call. Before dialling, the system checks every one of these points. If any one fails,
   there is no call:
   - the driver agreed to **calls** at this phone number (agreeing to texts is not enough);
   - the driver has not said "stop calling";
   - the driver is **not driving** (from the logbook), and the truck is **standing still**;
   - it is **9 am to 8 pm where the truck is**;
   - **nobody has already called** about this problem (at most one call per problem);
   - the automatic checks are on. Settings › Automatic checks › **Company cap → Off** stops every call at once.

If the driver is driving, or it is too late in the evening, the system does **not** try again later. The problem
moves on to its next step, which is the office.

## What the driver hears

The assistant waits for the driver to say "Hello?", then:

- **Opening:** "Hello, this is an automated assistant calling from Silvicom Inc." The owner still has to approve the
  full opening. It adds that the call is transcribed, that the driver can say "stop calling" at any time, and that the
  office number is 877-503-0525.
- **The problem:** the truck number, where it is, and how long it has been idling. It then asks if there is a reason.
- **No reason given:** it explains briefly that we are cutting down on fuel burned while trucks sit idle, and asks the
  driver to shut the engine off when it does not need to run.
- **Driver says "stop calling"** (in any words): it says we will not call again, and hangs up. That driver gets no
  more calls about this kind of problem. Their texts are not affected.
- **Voicemail:** one sentence only: "This is an automated assistant calling from Silvicom Inc. Please call the
  Silvicom office back. Thank you."
- A call lasts **2 minutes at most**. No keypad ("press 1"). Nothing is recorded as audio.

## What lands on the desk

On the problem's case in **Follow-ups**, in its messages, the call shows as a **Call** row:

- **The text:** "Automated call about truck 4411: idling about 40 min at …". Test calls add "Shadow — placed to the
  office test phone".
- **The result:**

  | You see | It means |
  |---|---|
  | **Queued** / **Sent** | The call is being placed or is ringing |
  | **Answered** | Someone picked up and talked |
  | **Voicemail** | An answering machine or voicemail picked up; the one sentence was left |
  | **No answer** | It rang for 30 seconds, and nobody picked up |
  | **Busy** | The line was busy |
  | **Failed** | The call could not be placed, and nobody was reached |
  | **Opted out** | The driver said "stop calling" |
  | **Call ended** | It hung up, and nothing more is known yet |

- **Behind the row**, the system also keeps:
  - a **one-line summary** of what the driver said, written by our own system;
  - whether they said "stop calling";
  - the **spoken words** (kept one year, then deleted).

  The desk does not show these yet. They will be on a **Calls** tab under Settings › Audit, which is still being built.

## What you do

- **Driver answered with a reason** (waiting at a dock, heat needed): nothing. The case shows the call.
- **No answer, voicemail, busy, or failed:** the problem goes on to the office as usual. Call the driver yourself if
  it matters.
- **The driver complains about the call:** tell the coordinator. You can switch every call off at once in
  Settings › Automatic checks › Company cap.
