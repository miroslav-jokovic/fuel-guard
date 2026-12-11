/**
 * The broker-mail module (BROKER-MAIL-READER-PLAN.md). Owns `broker_mail_messages` and the four
 * `mail_gateway_*` tables (0643); the mail gateway on Lambda writes them through `mailgw_*` functions,
 * and this module is where the API reads them. P1 added the heartbeat; P2 the page's
 * read and Settings › Broker mail (`routes.ts`); P3 the texts (`brokerMailTexts.ts`, in the `mail` lane).
 */
export { getGatewayHealth, gatewayHealthy, type GatewayHealth } from "./gatewayHealth.js";
export { brokerMailRouter } from "./routes.js";
export { startBrokerMailTextScheduler } from "./brokerMailTexts.js";
// BMW-4: the broker_mail worker's read of each load email (asks, urgency, references), in the `mail` lane.
export { startBrokerMailReadScheduler } from "./brokerMailRead.js";
// RW-M2: the bill inbox's mover; lane B's RW-B3 schedules it with its bill-run opener.
export { moveBillInbox, type BillArrival, type OpenRepairBillRun, type MoveCounts } from "./billInboxMover.js";
// D-RW48/D-RW54: the orgs the gateway reads a `repair_bills` mailbox for (the bill detector runs per org over it);
// the mover takes those plus the orgs with bills still in the inbox (audit M#3, Q1 ruling).
export { orgsWithRepairBillMailbox, billMoverOrgs } from "./repairBillOrgs.js";
