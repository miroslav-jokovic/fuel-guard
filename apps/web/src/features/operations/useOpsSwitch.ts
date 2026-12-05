import { useConfirm } from "@silvicom/ui";
import { OPS_SWITCH_MODE, isModeRaise, type OpsMode, type OpsPlaybookSettingsView, type OpsSwitchPosition } from "@silvicom/shared";
import { useStepUpRetry } from "@/composables/useStepUpRetry";
import { useToastStore } from "@/stores/toast";
import { OPS_MODE_WORDS } from "./opsWords";
import { useSaveOpsSwitch } from "./useOpsSettings";

/**
 * A worker's switch — Off · Shadow · On (D-ORC50) — as one behaviour wherever it is pressed: the worker's page (its
 * segmented control) and its row on the Automations table (the row's menu). Turning DOWN is one click and a confirm,
 * never a form: it is the kill switch, and a kill switch that asks for anything is not one. Turning UP is a confirm and
 * the app's password prompt (the API's fresh sign-in, `step_up_required`, through `useStepUpRetry`; the caller shows
 * `stepUpFor` in `OpsSwitchHost`), and the API audits it. No evidence is computed here: the evidence for On is the
 * replay and the Shadow days the page and the weekly briefing count (D-ORC59).
 */
const SWITCH_VERB: Record<OpsSwitchPosition, string> = { off: "Turn off", shadow: "Shadow", on: "Turn on" };

export function useOpsSwitch() {
  const save = useSaveOpsSwitch();
  const ask = useConfirm();
  const toast = useToastStore();
  const stepUp = useStepUpRetry();

  async function flip(view: OpsPlaybookSettingsView, name: string, p: OpsSwitchPosition): Promise<void> {
    const to: OpsMode = OPS_SWITCH_MODE[p];
    const from = view.settings.mode;
    if (to === from) return;
    const raise = isModeRaise(from, to);
    const ok = await ask({
      title: p === "off" ? `Turn off ${name}?` : p === "on" ? `Turn on ${name}?` : `Put ${name} in Shadow?`,
      message: raise ? `${OPS_MODE_WORDS[to].means} You will be asked for your password.` : OPS_MODE_WORDS[to].means,
      confirmLabel: SWITCH_VERB[p],
      tone: raise && p !== "on" ? undefined : "danger",
    });
    if (!ok) return;
    const send = async (): Promise<void> => {
      try {
        await save.mutateAsync({ key: view.playbook.key, mode: to, from });
        toast.success(`${name} is ${OPS_MODE_WORDS[to].label === "On" ? "on" : `in ${OPS_MODE_WORDS[to].label}`}`);
      } catch (e) {
        if (stepUp.holdForStepUp(e, send)) return;
        toast.error("Could not change the switch", e instanceof Error ? e.message : undefined);
      }
    };
    await send();
  }

  return { flip, pending: save.isPending, ...stepUp };
}
export type OpsSwitch = ReturnType<typeof useOpsSwitch>;
