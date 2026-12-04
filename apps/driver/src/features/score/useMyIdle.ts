import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { driverIdleResponseSchema, type DriverIdleResponse } from '@silvicom/shared';
import { apiFetch } from '@/lib/api';
import { ApiQueryError } from '@/lib/queryClient';

/** The driver's idle hours for one score week (`GET /api/me/idle`, DF-13, S8f). Off until a week is known. */
export function useMyIdle(week: { from: string; to: string } | null): UseQueryResult<DriverIdleResponse, Error> {
  return useQuery({
    queryKey: ['me', 'idle', week?.from ?? null, week?.to ?? null],
    enabled: week !== null,
    queryFn: async ({ signal }) => {
      const res = await apiFetch(`/api/me/idle?from=${week!.from}&to=${week!.to}`, { schema: driverIdleResponseSchema, signal });
      if (!res.ok || !res.data) {
        throw new ApiQueryError(res.error?.message ?? 'Could not load your idle time.', res.status, res.error?.code);
      }
      return res.data;
    },
  });
}
