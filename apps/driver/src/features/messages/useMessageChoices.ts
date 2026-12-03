import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  driverMessageChoicesResponseSchema,
  type DriverMessageChoiceRequest,
  type DriverMessageChoicesResponse,
} from '@silvicom/shared';
import { apiFetch } from '@/lib/api';
import { ApiQueryError } from '@/lib/queryClient';

/**
 * The driver's message categories (D-ORC37): which kinds of company message reach them, in this app AND by
 * text. One cache, read by both places that show it — the "Stop these reminders" action on a received message
 * and the Company messages list under More › Settings — so a choice made in one is right in the other.
 *
 * The write is DIRECT, not queued in the outbox: a driver who stops a reminder must see whether it took. A
 * stop that waited in a dead zone while the next reminder arrived would read as the app ignoring them.
 */
export const ME_MESSAGE_CHOICES_KEY = ['me', 'message-choices'] as const;

export function useMessageChoices(enabled = true): UseQueryResult<DriverMessageChoicesResponse, Error> {
  return useQuery({
    queryKey: ME_MESSAGE_CHOICES_KEY,
    enabled,
    queryFn: async ({ signal }) => {
      const res = await apiFetch('/api/me/message-choices', { schema: driverMessageChoicesResponseSchema, signal });
      if (!res.ok || !res.data) {
        throw new ApiQueryError(res.error?.message ?? 'Could not load your message settings.', res.status, res.error?.code);
      }
      return res.data;
    },
  });
}

/**
 * Stop or resume one category. `driverId` is the one the read above returned; the server refuses any other
 * (`not_your_driver_record`), and the re-read after any answer puts the screen back on the signed-in driver.
 */
export function useSetMessageChoice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: DriverMessageChoiceRequest) => {
      const res = await apiFetch('/api/me/message-choices', {
        method: 'POST',
        body: input,
        schema: driverMessageChoicesResponseSchema,
      });
      if (!res.ok || !res.data) {
        throw new ApiQueryError(res.error?.message ?? 'Could not save your choice.', res.status, res.error?.code);
      }
      return res.data;
    },
    onSuccess: (data) => qc.setQueryData(ME_MESSAGE_CHOICES_KEY, data),
    onSettled: () => void qc.invalidateQueries({ queryKey: ME_MESSAGE_CHOICES_KEY }),
  });
}
