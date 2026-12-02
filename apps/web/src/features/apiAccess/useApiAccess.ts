import { computed, type Ref } from "vue";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/vue-query";
import type {
  ApiTokenView,
  CreateTokenRequest,
  IssuedToken,
  TokenAccessView,
  TokenRequestBody,
  TokenRequestView,
  TokenUsageDay,
  UpdateTokenRequest,
} from "@silvicom/shared";
import { apiFetch } from "@/lib/api";
import { apiRefusal } from "@/composables/useStepUpRetry";

/**
 * Settings › API access against `/api/api-keys` (INTEGRATION-API-PLAN D-API17–D-API20, API-3).
 *
 * Every write throws `apiRefusal`, so a `step_up_required` refusal reaches the drawer that asked with its
 * `code` intact and `useStepUpRetry` can turn it into the password prompt. Every write refreshes the
 * whole `api-keys` family: approving a request changes the Requests tab AND the Tokens tab.
 */
const KEY = ["api-keys"] as const;

async function get<T>(path: string, fallback: string): Promise<T> {
  const r = await apiFetch<T>(path);
  if (!r.ok || !r.data) throw apiRefusal(r.error, fallback);
  return r.data;
}

async function send<T>(path: string, method: string, body: object, fallback: string): Promise<T> {
  const r = await apiFetch<T>(path, { method, body });
  if (!r.ok) throw apiRefusal(r.error, fallback);
  return r.data as T;
}

export const useTokensQuery = (enabled: Ref<boolean>) =>
  useQuery({
    queryKey: [...KEY, "tokens"],
    enabled,
    queryFn: async () => (await get<{ tokens: ApiTokenView[] }>("/api/api-keys", "Could not load API tokens")).tokens,
  });

export const useTokenRequestsQuery = () =>
  useQuery({
    queryKey: [...KEY, "requests"],
    queryFn: async () => (await get<{ requests: TokenRequestView[] }>("/api/api-keys/requests", "Could not load requests")).requests,
  });

export const useTokenUsageQuery = (days: Ref<number>, enabled: Ref<boolean>) =>
  useQuery({
    queryKey: computed(() => [...KEY, "usage", days.value]),
    enabled,
    queryFn: async () => (await get<{ usage: TokenUsageDay[] }>(`/api/api-keys/usage?days=${days.value}`, "Could not load API activity")).usage,
  });

const accessPath = (role: string, userId: string | null) =>
  `/api/api-keys/access?role=${encodeURIComponent(role)}${userId ? `&userId=${encodeURIComponent(userId)}` : ""}`;

const accessQuery = (role: string, userId: string | null) => ({
  queryKey: [...KEY, "access", role, userId] as const,
  queryFn: async () => (await get<TokenAccessView>(accessPath(role, userId), "Could not read this role's access")).access,
  staleTime: 60_000,
});

/** The most a token acting as `role` (or as one member) may reach — the scope grid's ceiling (D-API18). */
export function useTokenAccessQuery(role: Ref<string | null>, userId: Ref<string | null>) {
  return useQuery({
    queryKey: computed(() => [...KEY, "access", role.value, userId.value]),
    queryFn: () => accessQuery(role.value!, userId.value).queryFn(),
    enabled: computed(() => !!role.value),
    staleTime: 60_000,
  });
}

/** One reach per distinct role in the list, so its Access column can say "Custom: 6 read, 2 write". */
export function useRoleReaches(roles: Ref<string[]>) {
  const results = useQueries({ queries: computed(() => roles.value.map((r) => accessQuery(r, null))) });
  return computed(() => new Map(roles.value.map((r, i) => [r, results.value[i]?.data ?? null])));
}

function useWrite<V, T>(fn: (v: V) => Promise<T>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: KEY }) });
}

export const useCreateToken = () =>
  useWrite((body: CreateTokenRequest) => send<IssuedToken>("/api/api-keys", "POST", body, "Could not create the token"));

export const useUpdateToken = () =>
  useWrite((v: { id: string; body: UpdateTokenRequest }) =>
    send<{ key: ApiTokenView }>(`/api/api-keys/${v.id}`, "PATCH", v.body, "Could not change the token"),
  );

export const useRevokeToken = () =>
  useWrite((v: { id: string; reason: string }) =>
    send<{ key: ApiTokenView }>(`/api/api-keys/${v.id}/revoke`, "POST", { reason: v.reason }, "Could not revoke the token"),
  );

export const useReplaceToken = () =>
  useWrite((v: { id: string; graceHours: 0 | 24 | 168 }) =>
    send<IssuedToken>(`/api/api-keys/${v.id}/replace`, "POST", { graceHours: v.graceHours }, "Could not replace the token"),
  );

export const useAskForToken = () =>
  useWrite((body: TokenRequestBody) =>
    send<{ request: TokenRequestView }>("/api/api-keys/requests", "POST", body, "Could not send the request"),
  );

export const useWithdrawRequest = () =>
  useWrite((id: string) => send<unknown>(`/api/api-keys/requests/${id}/withdraw`, "POST", {}, "Could not withdraw the request"));

export const useApproveRequest = () =>
  useWrite((v: { id: string; body: CreateTokenRequest }) =>
    send<IssuedToken>(`/api/api-keys/requests/${v.id}/approve`, "POST", v.body, "Could not approve the request"),
  );

export const useDeclineRequest = () =>
  useWrite((v: { id: string; reason: string }) =>
    send<unknown>(`/api/api-keys/requests/${v.id}/decline`, "POST", { reason: v.reason }, "Could not decline the request"),
  );
