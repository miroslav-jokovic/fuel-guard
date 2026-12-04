import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { stopReadChecksResponseSchema, type StopReadChecksResponse } from '@silvicom/shared';
import { apiFetch } from '@/lib/api';
import { ApiQueryError } from '@/lib/queryClient';

/**
 * `GET /api/me/loads/:id/stops/:stopId/read-check` (LOAD-WIZARD-PLAN W7c). Asked only once the stop holds a document
 * the server has (a posted BOL or POD), and asked again every 20 s while a read is still running — the stop screen is
 * where the driver waits for "Add page 3", and a read takes seconds to a minute.
 */
export const READ_CHECK_POLL_MS = 20_000;

export function useStopReadChecks(loadId: string, stopId: string, enabled: boolean): UseQueryResult<StopReadChecksResponse, Error> {
  return useQuery<StopReadChecksResponse, Error>({
    queryKey: ['me', 'loads', loadId, 'stops', stopId, 'read-check'] as const,
    enabled,
    refetchInterval: (q) => (q.state.data?.checks.some((c: StopReadChecksResponse['checks'][number]) => c.state === 'reading') ? READ_CHECK_POLL_MS : false),
    queryFn: async ({ signal }) => {
      const res = await apiFetch(`/api/me/loads/${loadId}/stops/${stopId}/read-check`, { schema: stopReadChecksResponseSchema, signal });
      if (!res.ok || !res.data) throw new ApiQueryError(res.error?.message ?? 'Could not check the paper you sent.', res.status, res.error?.code);
      return res.data;
    },
  });
}
