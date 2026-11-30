# 2026-11-29 — The desk at a desk (owner's screenshot, Mac, about 1420 px wide)

- Owner: the Follow-ups page "is set for tablets and mobile screens and it looks bad". Reproduced with a mouse at 1419 px: the touch floor was off, so the problem was the desk itself.
- Cause 1: every phone number and link on the desk was written `min-h-12`, unconditionally.
  - A list card was 164 px tall, so about 2½ fit on one screen.
  - Now the 48 px height applies under the touch floor only (`useTouchTargets`), and the phone sits on the driver's line.
  - Files: the page, `FollowUpDetailBody`, `FollowUpGroupDrawer`, `FollowUpWarnings`.
- Cause 2: with two panes (D-WD31), the 60 % detail pane opened empty.
  - Now the first line opens by itself, written in place, so Back still leaves in one step.
  - It happens once per visit: `Esc` clears the pane and it stays clear.
  - Not in By driver, where a click opens a person's drawer.
  - Opening a line only reads it.
- Test: `followUps.atDesk.spec.ts` "at a desk the first line opens by itself, Esc keeps the pane clear, and a list card is not phone-tall". Mutation-checked: it fails without the auto-open.
