import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { driverHomeTimeResponseSchema, type DriverHomeTimeResponse } from '@silvicom/shared';
import { apiFetch } from '@/lib/api';
import { ApiQueryError } from '@/lib/queryClient';

/** The driver's own home time (`GET /api/me/home-time`, DF-18, S8e), parsed with the shared contract. */
export const ME_HOME_TIME_KEY = ['me', 'home-time'] as const;

export function useMyHomeTime(): UseQueryResult<DriverHomeTimeResponse, Error> {
  return useQuery({
    queryKey: ME_HOME_TIME_KEY,
    queryFn: async ({ signal }) => {
      const res = await apiFetch('/api/me/home-time', { schema: driverHomeTimeResponseSchema, signal });
      if (!res.ok || !res.data) {
        throw new ApiQueryError(res.error?.message ?? 'Could not load your home time.', res.status, res.error?.code);
      }
      return res.data;
    },
  });
}
