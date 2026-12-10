# 2026-12-10 · DSW plan · load finding put at the centre

The owner asked for four changes to `DISPATCH-WORKERS-PLAN.md` and answered "Yes, update the plan" to them:
posted times treated as movable (D-DSW111), loads ordered by rate per mile (D-DSW69), more of the work and more
AI on finding loads (D-DSW110, D-DSW113 – D-DSW115), and his list of nine outside sources (§5.11).

- 75 units became 82, AI in nine instead of five. New: RES-29, RES-30, LOG-19, LOG-20, JDG-3, JDG-4, MKT-14.
- New steps DSW-S7, DSW-S8, DSW-J3 – DSW-J5; new question Q-DSW40; new measurements M40, M41.
- Nothing in Build 1's bar changed. What was moved earlier runs beside it, in Shadow.
- For the broker-mail plan: its open pull request 3273 already designs the e-mail offer reader (BM-W5, `mail_offers`),
  so RES-29 is that reader and is built there. It is asked to keep two more things per offer (O3). Both pull
  requests edit this plan's O3 and DSW-S6 rows; whichever merges second keeps this file's O3.
- For the orchestrator plan: flow A's judges are single calls, not runner conversations (D-DSW115).
