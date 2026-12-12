/**
 * messaging — office↔driver threads and the notification fabric, twelfth module (carved
 * 2026-08-27, docs/ARCHITECTURE.md §4).
 *
 * Owns `message_threads`, `messages`, `message_reports`, `thread_participants`,
 * `notification_events`, `notification_preferences`, `notification_reads`,
 * `notification_dedupe_keys` (0432: the idempotency ledger that outlives the pruned inbox) — and
 * `device_push_tokens`, corrected here from the doc's driver-app parking: its writers are the
 * notification machinery, and the manifest is the enforcement. The root rule survives the move
 * unchanged: `notify()` → the `emit_notification` RPC (entitlement, mutes, quiet hours, dedupe)
 * — never hand-inserted rows — and it reaches the driver app only; office-facing delivery stays
 * email until a web inbox exists.
 *
 * Nearly every module tells somebody something, so the inbound edges (`* -> messaging`) are the
 * most-shared interface in the graph: evidence's DQ alerts, roster's credential issuance, fuel's
 * transaction alerts, efs's processing results, recruiting's nudges.
 */
export { messagesRouter } from "./routes/messages.js";
export { chatRouter } from "./routes/chat.js";
export { chatRouters } from "./routes/chatMount.js";
export { notificationsRouter } from "./routes/notifications.js";
export { keysAlreadySent, notify, revokePushTokens } from "./notify.js";
export { recordCommunication, recordCommunicationEvent, type RecordOptions } from "./communications.js";
export { recordEmailSend, recordSmsSend } from "./communicationsSenders.js";
export { readCaseCommunications, type CaseCommunication, type CaseCommunicationScope } from "./communicationsReads.js"; // ORC-C3, on assignment: a case's messages for the desk
export { readRunTextReply, type RunTextReply } from "./runReplies.js"; // RW-R5 slice 2: a run's text and the driver's first answer (D-RW85)
// The orchestrator's driver actions and what became of them (ORC-M2, D-ORC15/D-ORC18 amended 2026-12-02).
export { messageDriver } from "./actions/messageDriver.js";
export { textDriver } from "./actions/textDriver.js";
export { notifyDriver, notifyDriverPrecheck } from "./actions/notifyDriver.js";
export { readDriverContactConsents, recordDriverContactConsent, type ContactConsentRecord } from "./driverContactConsents.js";
export { driverConsentRouter } from "./routes/driverConsent.js";
export { trainingDriverLine } from "./driverVerbalConsent.js";
export { publicDriverConsentRouter } from "./routes/publicDriverConsent.js";
export { recordDriverSmsReceipt, settleDriverMessages, type DriverLineStop, type InboundMessage } from "./actions/driverMessageFacts.js";
export { startDriverMessageSettleScheduler } from "./actions/driverMessageSettle.js";
// ORC-M4: a driver's category opt-outs (D-ORC37), and the two reach facts a playbook chooses a channel on
// (the live-app rule, and an app message's read state from the driver's read marker).
export { driverMessageOptOuts, recordDriverMessageChoice } from "./communicationsOptOuts.js";
export { driverAppLive, messageReadState } from "./communicationsReach.js";
// Alert routing (NOTIFICATION-ROUTING-PLAN D-NR3/D-NR4): who hears an alert, and the one sender.
export { sendAlerts, recipientsFor, readAlertAudience, readAlertRoutes, type AlertAudience, type AlertEvent, type AlertSendResult } from "./alertRouting.js";
// A composed email on an alert's route, and the caller's own deliveries (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1).
export { emailOnRoute, readOwnDeliveries, readOwnDelivery, type OwnDeliveryRow, type RoutedEmail, type RoutedEmailOutcome } from "./routedEmail.js";
export { notifyForTransaction } from "./notifications.js";
export { startNotificationPushScheduler } from "./notificationPush.js";
export { startChatLedgerVerifyScheduler } from "./chatLedgerVerify.js";
export { startRealtimeProbeScheduler } from "./realtimeProbe.js";
export { startChatExportSweeper } from "./chatExportSweeper.js";
export { getRealtimeHealth, realtimeHealthy, type RealtimeHealth } from "./realtimeHealth.js";
export { getPushHealth, pushHealthy, type PushHealth } from "./pushHealth.js";
export { lastAppCheckIns, loginForDriver } from "./notify.js";
export { alertRoutingRouter, myAlertsRouter } from "./routes/alertRouting.js";
// The magic-number check on an uploaded file's first bytes. Exported for the lumper cases' revised RC
// (LUMPER-REVISED-RC-PLAN LRC3), so "is this really a PDF" has one definition.
export { bytesAreKind } from "./chatFiles.js";
export { drainAlertTexts, readAlertTextQuiet, recordAlertTextReceipt, type AlertTextClock, type AlertTextDrain, type DoorCheck, type DoorVerdict } from "./alertTexts.js";
export { handleAlertInboundSms } from "./alertContacts.js";
// Q-ORC21: the on-call people an urgent text cannot reach — the daily briefing names them (ORC-R1).
export { readOnCallTextGaps } from "./onCallNumbers.js";
// The driver-operations line (D-TR19): consent by number, STOP by reply; training texts through it.
export { DRIVER_TEXT_LINE, driverLineTexter, driverNumberState, handleDriverLineInboundSms, type DriverLineInboundResult, type DriverLineTexter, type DriverNumberState } from "./driverLine.js";
// ORC-V1 (lane V, D-ORC75): the automated driver call — Shadow only, to the office test phone.
export { callDriver, callDriverPrecheck, officeTestCall, voiceConfig, voiceSettleDeps, voiceWebhooksRouter, type CallContext, type CallRails } from "./voice/index.js";
