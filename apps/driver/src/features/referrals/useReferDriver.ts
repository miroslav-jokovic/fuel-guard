import { useMutation } from '@tanstack/react-query';
import { enqueue, newClientId } from '@/data/outbox';
import { DRIVER_REFERRAL_KIND } from '@/data/handlers';

/** Queue a referral (DF-19): saved on the phone first, sent when there is signal; the record id keys the lead. */
export function useReferDriver() {
  return useMutation({
    mutationFn: async (input: { full_name: string; phone: string; note: string | null }) => {
      await enqueue({ id: newClientId(), kind: DRIVER_REFERRAL_KIND, payload: input });
    },
  });
}
