# RW-M4 — the orgs with a `repair_bills` mailbox (D-RW48, D-RW54) · lane M · 2026-12-09

**What:** `orgsWithRepairBillMailbox(admin) → string[]`, exported from `apps/api/src/modules/broker-mail`
(`repairBillOrgs.ts`). No migration.

**Facts measured on origin/main before writing it:**
- 0741's `mailgw_mailbox_list(p_org)` is the list the gateway's cycle reads. It drops an added mailbox that is off a
  company mail domain, off `mail_gateway_config.approved_mailboxes` while that list is in force, or has no purpose
  left. Derived dispatcher rows carry `broker_mail` only, so only an added row can carry `repair_bills`.
- Before this, broker-mail exported no cross-org reader; `moveBillInbox` takes one org.

**How it answers:** one candidate read (added rows whose purposes contain `repair_bills`, distinct orgs), then
`mailgw_mailbox_list` per candidate org, keeping an org only if a row it returns is read for `repair_bills`. The
not-approved exclusion is therefore 0741's own SQL, not a restatement (pinned by the mail-gateway-approval matrix).
A failed read throws instead of answering "no orgs".

**Proof:** `repairBillOrgs.test.ts` — "counts an org the gateway reads a repair_bills mailbox for; not a
broker_mail-only org, nor one whose bills mailbox is not approved", plus the empty and failed-read cases.

**Wiring (MAIN's):** lane B's bill detector schedule and `moveBillInbox` both run per org over this reader.
