import { computed } from "vue";
import { DRIVER_CONSENT_SECTIONS } from "@silvicom/shared";
import { useSessionStore } from "@/stores/session";

/**
 * Who may read and act on drivers' consent (ORC-CN4): anybody who can view, or manage, ANY of the consent sections —
 * Dispatch or Safety. The same list the API's `consentGate` reads, so a button is never offered that the API refuses,
 * and a safety manager is no longer left out (`dispatch: none`) while chasing unsigned forms.
 */
export function useConsentAccess() {
  const session = useSessionStore();
  return {
    canView: computed(() => DRIVER_CONSENT_SECTIONS.some((s) => session.canView(s))),
    canManage: computed(() => DRIVER_CONSENT_SECTIONS.some((s) => session.can(s))),
  };
}
