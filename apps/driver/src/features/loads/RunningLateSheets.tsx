import { useState } from 'react';
import type { RunningLateReason } from '@silvicom/shared';
import { ChoiceSheet, useToast } from '@/components';
import { haptics } from '@/lib/haptics';
import { lateReasonChoices, lateTimeChoices } from './runningLateModel';
import { useReportLate } from './useLoads';

/**
 * "Running late" (DF-10, S8d) as two short questions, one after the other: when will you be there, then why.
 * Both are `ChoiceSheet`s — the decline flow's anatomy — so a driver who knows one knows the other. Queued on the
 * phone first like every load action; the toast says where it shows, because nothing on the phone changes.
 */
export function RunningLateSheets({
  open,
  loadId,
  stop,
  clock,
  onClose,
}: {
  open: boolean;
  loadId: string;
  stop: { id: string; name: string };
  clock: (iso: string) => string;
  onClose: () => void;
}) {
  const toast = useToast();
  const report = useReportLate();
  const [eta, setEta] = useState<string | null>(null);
  const close = () => {
    setEta(null);
    onClose();
  };
  const send = async (reason: RunningLateReason) => {
    const at = eta!;
    close();
    try {
      await report.mutateAsync({ loadId, stopId: stop.id, eta: at, reason });
      haptics.success();
      toast.show(`Dispatch will see your new time, ${clock(at)}, for ${stop.name}`);
    } catch {
      toast.show('Could not save that on this phone. Try again.');
    }
  };
  return (
    <>
      <ChoiceSheet
        visible={open && eta === null}
        title={`When will you be at ${stop.name}?`}
        message="Pick your new time. Dispatch sees it with your reason."
        choices={lateTimeChoices(Date.now(), clock)}
        onChoose={(minutes) => setEta(new Date(Date.now() + Number(minutes) * 60_000).toISOString())}
        onCancel={close}
      />
      <ChoiceSheet<RunningLateReason>
        visible={open && eta !== null}
        title="Why are you running late?"
        message={eta ? `New time ${clock(eta)}.` : undefined}
        choices={lateReasonChoices()}
        onChoose={(reason) => void send(reason)}
        onCancel={close}
      />
    </>
  );
}
