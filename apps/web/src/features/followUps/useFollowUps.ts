import type { Ref } from "vue";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import type {
  FollowUpActionRequest,
  FollowUpAssignees,
  FollowUpBulkActionRequest,
  FollowUpCategory,
  FollowUpDeskSection,
  FollowUpDetail,
  FollowUpList,
  FollowUpRuleSave,
  FollowUpRules,
  FollowUpTruckCodes,
  OffRouteView,
  FollowUpVideo,
  IdleEpisodeList,
  IdleEpisodeQuery,
  OpsActionDecisionResult,
} from "@silvicom/shared";
import { apiFetch } from "@/lib/api";

/**
 * The warning desk against `/api/follow-ups` (WARNING-DESK-PLAN WD4/WD5). WHICH categories arrive is the
 * API's answer — each section's desk its own categories, Route alone for dispatch's (D-WD13, D-ORC41) — so
 * nothing here filters by permission, and nothing here can widen it.
 */
const KEY = ["follow-ups"] as const;

/** The desk's tick is five minutes; a minute's refresh keeps "2 h ago" and a colleague's call current. */
const REFRESH_MS = 60_000;

/** One desk's list (D-ORC41); `on_call` is the other desks' urgent cases, for an on-call role (Q-ORC12). */
export function useFollowUpsQuery(desk: Ref<FollowUpDeskSection>, category: Ref<FollowUpCategory | "all" | "on_call">, closed: Ref<boolean>, mine: Ref<boolean>) {
  return useQuery({
    queryKey: [...KEY, "list", desk, category, closed, mine] as const,
    placeholderData: keepPreviousData,
    refetchInterval: REFRESH_MS,
    queryFn: async (): Promise<FollowUpList> => {
      const qs = new URLSearchParams({ desk: desk.value, category: category.value, status: closed.value ? "closed" : "open" });
      if (mine.value) qs.set("mine", "1");
      const r = await apiFetch<FollowUpList>(`/api/follow-ups?${qs.toString()}`);
      if (!r.ok || !r.data) throw new Error(r.error?.message ?? "Could not load the follow-ups");
      return r.data;
    },
  });
}

export function useFollowUpDetailQuery(id: Ref<string | null>) {
  return useQuery({
    queryKey: [...KEY, "detail", id] as const,
    enabled: () => id.value !== null,
    queryFn: async (): Promise<FollowUpDetail> => {
      const r = await apiFetch<FollowUpDetail>(`/api/follow-ups/${id.value}`);
      if (!r.ok || !r.data) throw new Error(r.error?.message ?? "Could not load this follow-up");
      return r.data;
    },
  });
}

/** One action. A 409 means a colleague acted first: the lists refresh either way, so the drawer shows their act. */
export function useFollowUpAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { id: string } & FollowUpActionRequest) => {
      const { id, ...body } = v;
      const r = await apiFetch(`/api/follow-ups/${id}/actions`, { method: "POST", body });
      if (!r.ok) throw new Error(r.error?.message ?? "Could not save that");
      return v;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

/**
 * One act on several lines at once, all or none (D-WD26 a driver's lines, D-WD30 the bulk bar) — the
 * same values on every line, each at the version the person saw.
 */
export function useFollowUpBulkAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: FollowUpBulkActionRequest) => {
      const r = await apiFetch(`/api/follow-ups/actions`, { method: "POST", body });
      if (!r.ok) throw new Error(r.error?.message ?? "Could not save that");
      return body;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

/**
 * Who a line of this category can be given to — the holders of its screen (D-WD22, B2). Asked only when
 * the person picks "Give it to…"; the list changes when somebody's permissions do, so five minutes.
 */
export function useFollowUpAssigneesQuery(category: Ref<FollowUpCategory | null>, enabled: Ref<boolean>) {
  return useQuery({
    queryKey: [...KEY, "assignees", category] as const,
    enabled: () => enabled.value && category.value !== null,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<FollowUpAssignees> => {
      const r = await apiFetch<FollowUpAssignees>(`/api/follow-ups/assignees?category=${category.value}`);
      if (!r.ok || !r.data) throw new Error(r.error?.message ?? "Could not load who can take it");
      return r.data;
    },
  });
}

/** A fresh signed link, asked on the click and never cached: it lives about 8 hours (D-WD7). */
export function useFollowUpVideo() {
  return useMutation({
    mutationFn: async (v: { id: string; eventId: string }): Promise<FollowUpVideo> => {
      const r = await apiFetch<FollowUpVideo>(`/api/follow-ups/${v.id}/video/${encodeURIComponent(v.eventId)}`);
      if (!r.ok || !r.data) throw new Error(r.error?.message ?? "Could not fetch the video");
      return r.data;
    },
  });
}

/**
 * A maintenance follow-up's truck codes (D-ORM9), read when the drawer opens. Not polled: a reading
 * changes when the truck's controllers do, and the drawer is open for minutes. A minute's staleness
 * lets a person close and reopen the drawer without asking Samsara again.
 */
export function useFollowUpTruckCodesQuery(id: Ref<string>) {
  return useQuery({
    queryKey: [...KEY, "codes", id] as const,
    staleTime: 60_000,
    queryFn: async (): Promise<FollowUpTruckCodes> => {
      const r = await apiFetch<FollowUpTruckCodes>(`/api/follow-ups/${id.value}/codes`);
      if (!r.ok || !r.data) throw new Error(r.error?.message ?? "Could not read the truck's codes");
      return r.data;
    },
  });
}

/**
 * An Out of route warning on our map (D-ORM1, D-ORM5), asked for on the click like a video — one Samsara
 * GPS read and at most two HERE routes, so never on open. The API keeps its answer a minute.
 */
export function useFollowUpRouteView() {
  return useMutation({
    mutationFn: async (v: { id: string; warningId: string }): Promise<OffRouteView> => {
      const r = await apiFetch<OffRouteView>(`/api/follow-ups/${v.id}/route/${v.warningId}`);
      if (!r.ok || !r.data) throw new Error(r.error?.message ?? "Could not draw this on the map");
      return r.data;
    },
  });
}

export function useFollowUpRulesQuery() {
  return useQuery({
    queryKey: [...KEY, "rules"] as const,
    queryFn: async (): Promise<FollowUpRules> => {
      const r = await apiFetch<FollowUpRules>("/api/follow-ups/rules");
      if (!r.ok || !r.data) throw new Error(r.error?.message ?? "Could not load the follow-up rules");
      return r.data;
    },
  });
}

export function useSaveFollowUpRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { key: string; rule: FollowUpRuleSave }) => {
      const r = await apiFetch(`/api/follow-ups/rules/${encodeURIComponent(v.key)}`, { method: "PUT", body: v.rule });
      if (!r.ok) throw new Error(r.error?.message ?? "Could not save the rule");
      return v;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [...KEY, "rules"] }),
  });
}

export function useResetFollowUpRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (key: string) => {
      const r = await apiFetch(`/api/follow-ups/rules/${encodeURIComponent(key)}`, { method: "DELETE" });
      if (!r.ok) throw new Error(r.error?.message ?? "Could not reset the rule");
      return key;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [...KEY, "rules"] }),
  });
}

/**
 * Follow-ups › Idling (IDLE-TEXTS-PLAN IT4): the idle-text episodes from `/api/idle/episodes`. Refreshed each
 * minute, the detector's own pace, so a stop's minutes and decision move while the tab is open.
 */
export function useIdleEpisodesQuery(days: Ref<IdleEpisodeQuery>) {
  return useQuery({
    queryKey: [...KEY, "idle-episodes", days] as const,
    placeholderData: keepPreviousData,
    refetchInterval: REFRESH_MS,
    queryFn: async (): Promise<IdleEpisodeList> => {
      const params = new URLSearchParams();
      if (days.value.from) params.set("from", days.value.from);
      if (days.value.to) params.set("to", days.value.to);
      const qs = params.toString();
      const r = await apiFetch<IdleEpisodeList>(`/api/idle/episodes${qs ? `?${qs}` : ""}`);
      if (!r.ok || !r.data) throw new Error(r.error?.message ?? "Could not load the idling stops");
      return r.data;
    },
  });
}

/**
 * A person decides the action a playbook run prepared in `confirm` (ORC-K4b's `POST /api/ops/actions/:id/
 * confirm|reject`; ORC-C4). Who may is the API's answer — Q-ORC23's `canDecideHeldAction`, the managers of the
 * desk that lists the case; the desk asks the same function only to hide buttons that would be refused. The case and its run refresh either way, so a colleague's decision shows.
 */
export function useOpsActionDecision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { actionId: string; decision: "confirm" | "reject" }) => {
      const r = await apiFetch<OpsActionDecisionResult>(`/api/ops/actions/${v.actionId}/${v.decision}`, { method: "POST", body: {} });
      if (!r.ok || !r.data) throw new Error(r.error?.message ?? "Could not save that");
      return r.data;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}
