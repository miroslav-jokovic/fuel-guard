# 2026-11-30 — A table beside the open line (owner's screenshot, 2,480 px monitor, after the release)

- Owner, after #2782 reached production: the page looked "same as it was" — "on larger screens we should have tables and not cards".
- Cause: with two panes the list was told `cards` unconditionally (D-WD31 as first built), and the split was a fixed 40/60.
  - On a 2,480 px window the list got ~690 px and the detail ~1,030 px.
  - From 640 px the card list splits in two columns (`DataTableCards`, `@[40rem]`), so the cards zigzagged with the time and state floating mid-card.
- D-WD31 amended:
  - **Split.** The detail is half the layout's width, held between 416 and 672 px, and the list takes the rest (`ListDetailLayout`). The detail is a call script and a two-field form: 672 px reads it whole.
  - **Form.** `ListDetailLayout` tells its `#list` slot the list's width. Follow-ups draws a table from 600 px of list and cards below that.
  - **Fitting.** The table's cells wrap (`:nowrap="false"`) over minimum column widths. Its narrowest is 592 px (measured), under the 640 px where cards would split, so the zigzag cannot return.
- Measured with a mouse, list width by window: 1440 → 545 (one column of cards), 1650 → 645 (table), 1920 → 868 (table), 2480 → ~1,450 (table). The detail stops at 672. Swept 1,100–2,600 px in 50 px steps: the table never scrolls sideways, and the cards never form two columns.
- Tests:
  - `followUps.wideDesk.spec.ts` "a wide desk lists follow-ups in a table beside a pane held to 672 px; a laptop gets one column of cards". Mutation-checked: it fails with cards forced in two panes.
  - `ListDetailLayout.test.ts` "gives the detail half the width held to 416–672 px, the list the rest, and tells the list; all of it in one pane".
