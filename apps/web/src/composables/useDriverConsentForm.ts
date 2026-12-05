import { computed, type Ref } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import type { DriverConsentFormView, SignDriverConsentRequest } from "@silvicom/shared";

/**
 * The driver's signed consent form (ORC-CN1, D-ORC80), on its public link. The token is the credential; nothing here
 * holds a session. A failed link is not retried: it does not become valid by being asked again, and a retry storm is
 * what the endpoint's rate limit exists to stop (the application link's rule).
 */
async function publicConsentFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/public/driver-consent${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const body = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
  if (!res.ok) {
    throw Object.assign(new Error(body?.error?.message ?? "This link does not work. Ask the office for a new one."), {
      code: body?.error?.code ?? "link_not_found",
    });
  }
  return body as T;
}

const key = (token: string) => ["driver-consent-form", token] as const;

export function useDriverConsentForm(token: Ref<string>) {
  return useQuery({
    queryKey: computed(() => key(token.value)),
    enabled: computed(() => Boolean(token.value)),
    retry: false,
    queryFn: () => publicConsentFetch<DriverConsentFormView>(`/${token.value}`),
  });
}

export function useSignDriverConsent(token: Ref<string>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SignDriverConsentRequest) =>
      publicConsentFetch<DriverConsentFormView>(`/${token.value}/sign`, { method: "POST", body: JSON.stringify(body) }),
    onSuccess: (view) => qc.setQueryData(key(token.value), view),
  });
}
