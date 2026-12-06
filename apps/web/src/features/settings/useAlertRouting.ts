import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  alertRoutingViewSchema,
  briefingSendingSchema,
  homeTimeSettingsSchema,
  lumperReminderStatusSchema,
  myAlertContactSchema,
  myAlertsSchema,
  type AlertKey,
  type BriefingKind,
  type BriefingSending,
  type AlertTextQuiet,
  type MyAlertContact,
  type AlertRoute,
  type AlertRoutingView,
  type HomeTimeSettings,
  type LumperReminderStatus,
  type MyAlerts,
} from "@silvicom/shared";
import { apiFetch, type ApiResult } from "@/lib/api";
import { HOME_TIME_KEY } from "@/components/homeTime/useHomeTime";

/**
 * Alert routing's data layer (HOME-TIME-PLAN HT5): Settings › Notifications' routing section
 * (`/api/alert-routing`), the home-time thresholds (`/api/roster/home-time/settings`) and the caller's
 * own "My alerts" (`/api/me/alerts`). ⚠ `apiFetch` serialises the body itself.
 */
export const ALERT_ROUTING_KEY = ["alert-routing"] as const;
const MY_ALERTS_KEY = ["my-alerts"] as const;
const THRESHOLDS_KEY = ["home-time-settings"] as const;
const LUMPER_REMINDERS_KEY = ["lumper-reminder-settings"] as const;
const BRIEFING_SENDING_KEY = ["briefing-sending"] as const;

async function read<T>(call: Promise<ApiResult<T>>, fallback: string): Promise<T> {
  const res = await call;
  if (!res.ok || res.data === undefined) throw new Error(res.error?.message ?? fallback);
  return res.data;
}

export function useAlertRouting() {
  return useQuery({
    queryKey: ALERT_ROUTING_KEY,
    queryFn: async (): Promise<AlertRoutingView> => alertRoutingViewSchema.parse(await read(apiFetch<AlertRoutingView>("/api/alert-routing"), "Could not load who is told.")) as AlertRoutingView,
  });
}

/** Both writes change what "My alerts" says for the person saving, so that answer is asked again too. */
function useRoutingWrite<V>(call: (v: V) => Promise<ApiResult<unknown>>, fallback: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: V): Promise<void> => {
      await read(call(v), fallback);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ALERT_ROUTING_KEY });
      void qc.invalidateQueries({ queryKey: MY_ALERTS_KEY });
    },
  });
}

export const useSaveAlertRoutes = () =>
  useRoutingWrite<{ alert: AlertKey; routes: AlertRoute[] }>((v) => apiFetch(`/api/alert-routing/${v.alert}`, { method: "PUT", body: { routes: v.routes } }), "Could not save who is told.");

export const useResetAlertRoutes = () =>
  useRoutingWrite<{ alert: AlertKey }>((v) => apiFetch(`/api/alert-routing/${v.alert}`, { method: "DELETE" }), "Could not go back to the defaults.");

export function useHomeTimeThresholds() {
  return useQuery({
    queryKey: THRESHOLDS_KEY,
    queryFn: async (): Promise<HomeTimeSettings> =>
      homeTimeSettingsSchema.parse((await read(apiFetch<{ settings: HomeTimeSettings }>("/api/roster/home-time/settings"), "Could not load the alert times.")).settings),
  });
}

export function useSaveHomeTimeThresholds() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (settings: HomeTimeSettings): Promise<void> => {
      await read(apiFetch("/api/roster/home-time/settings", { method: "PUT", body: settings }), "Could not save the alert times.");
    },
    // The board's chips are judged on the same numbers, and its list carries them.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: THRESHOLDS_KEY });
      void qc.invalidateQueries({ queryKey: HOME_TIME_KEY });
    },
  });
}

/** What the signed-in person receives; asked only while the panel is open. */
export function useMyAlerts(enabled: Ref<boolean>) {
  return useQuery({
    queryKey: MY_ALERTS_KEY,
    enabled: computed(() => enabled.value),
    queryFn: async (): Promise<MyAlerts> => myAlertsSchema.parse(await read(apiFetch<MyAlerts>("/api/me/alerts"), "Could not load your alerts.")) as MyAlerts,
  });
}

export const useSaveAlertTextHours = () =>
  useRoutingWrite<AlertTextQuiet>((quiet) => apiFetch("/api/alert-routing/text-hours", { method: "PUT", body: quiet }), "Could not save the quiet hours.");

// ── the signed-in person's own number for text alerts (D-HT17) ────────────────────────────────────

const MY_PHONE_KEY = ["my-alerts", "phone"] as const;

export function useMyAlertContact(enabled: Ref<boolean>) {
  return useQuery({
    queryKey: MY_PHONE_KEY,
    enabled: computed(() => enabled.value),
    queryFn: async (): Promise<MyAlertContact> => myAlertContactSchema.parse(await read(apiFetch<MyAlertContact>("/api/me/alerts/phone"), "Could not load your text alerts.")),
  });
}

/** Each step answers with where the person now stands, which becomes the cache: no second request to draw it. */
function useContactStep<V>(call: (v: V) => Promise<ApiResult<MyAlertContact>>, fallback: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: V): Promise<MyAlertContact> => myAlertContactSchema.parse(await read(call(v), fallback)),
    onSuccess: (contact) => {
      qc.setQueryData(MY_PHONE_KEY, contact);
      // An admin's routing page shows who can be texted.
      void qc.invalidateQueries({ queryKey: ALERT_ROUTING_KEY });
    },
  });
}

export const useStartAlertPhone = () => useContactStep<{ phone: string }>((v) => apiFetch("/api/me/alerts/phone", { method: "POST", body: { phone: v.phone, agreed: true } }), "Could not text that number.");
// The page asks only with the consent box ticked, beside the code (Q-ORC21): `agreed` is that tick.
export const useConfirmAlertPhone = () => useContactStep<{ code: string }>((v) => apiFetch("/api/me/alerts/phone/confirm", { method: "POST", body: { code: v.code, agreed: true } }), "Could not check the code.");
/**
 * Settings › Notifications' "Send confirmation code" for an on-call person the urgent text cannot reach
 * (Q-ORC21): the person's own confirmation flow, started for them at the number on file. The list is re-read
 * so the row says a code is out.
 */
export function useSendOnCallCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (userId: string): Promise<MyAlertContact> =>
      myAlertContactSchema.parse(await read(apiFetch(`/api/alert-routing/on-call/${encodeURIComponent(userId)}/code`, { method: "POST", body: {} }), "Could not send the code.")),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ALERT_ROUTING_KEY }),
  });
}

export const useStopAlertTexts = () => useContactStep<void>(() => apiFetch("/api/me/alerts/phone/stop", { method: "POST", body: {} }), "Could not stop text alerts.");

/** The daily lumper reminder's switch (LUMPER-REVISED-RC-PLAN D-LRC9), its author, and the last morning it ran. */
export function useLumperReminderStatus() {
  return useQuery({
    queryKey: LUMPER_REMINDERS_KEY,
    queryFn: async (): Promise<LumperReminderStatus> =>
      lumperReminderStatusSchema.parse(await read(apiFetch<LumperReminderStatus>("/api/lumper-reminders/settings"), "Could not load the lumper reminder setting.")),
  });
}

export function useSaveLumperReminders() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (remindersOn: boolean): Promise<void> => {
      await read(apiFetch("/api/lumper-reminders/settings", { method: "PUT", body: { remindersOn } }), "Could not save the lumper reminder setting.");
    },
    // The Lumper fees page says whether the reminder is on, from its own list.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: LUMPER_REMINDERS_KEY });
      void qc.invalidateQueries({ queryKey: ["lumper-cases"] });
    },
  });
}

/** Whether each operations briefing is sent (0727): off until an admin switches it on, owner ruling 2026-12-06. */
export function useBriefingSending() {
  return useQuery({
    queryKey: BRIEFING_SENDING_KEY,
    queryFn: async (): Promise<BriefingSending> =>
      briefingSendingSchema.parse(await read(apiFetch<BriefingSending>("/api/briefing-settings"), "Could not load whether the briefings are sent.")),
  });
}

export function useSaveBriefingSending() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { kind: BriefingKind; on: boolean }): Promise<void> => {
      await read(apiFetch("/api/briefing-settings", { method: "PUT", body: v }), "Could not save whether the briefing is sent.");
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: BRIEFING_SENDING_KEY }),
  });
}
