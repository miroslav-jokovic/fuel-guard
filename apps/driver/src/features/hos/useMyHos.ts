import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { driverHosResponseSchema, type DriverHosResponse } from '@silvicom/shared';
import { apiFetch } from '@/lib/api';
import { ApiQueryError } from '@/lib/queryClient';

/**
 * The driver's own HOS clocks (`GET /api/me/hos`, DF-12, S8b), parsed with the shared contract. Re-read every five
 * minutes — the poll that fills `driver_hos_clocks` runs that often, so asking more often only re-reads the same row.
 */
export const ME_HOS_KEY = ['me', 'hos'] as const;

export function useMyHos(): UseQueryResult<DriverHosResponse, Error> {
  return useQuery({
    queryKey: ME_HOS_KEY,
    refetchInterval: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const res = await apiFetch('/api/me/hos', { schema: driverHosResponseSchema, signal });
      if (!res.ok || !res.data) {
        throw new ApiQueryError(res.error?.message ?? 'Could not load your hours.', res.status, res.error?.code);
      }
      return res.data;
    },
  });
}
