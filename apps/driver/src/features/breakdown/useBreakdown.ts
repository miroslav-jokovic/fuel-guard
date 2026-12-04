import { useMutation, useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { DriverBreakdownUnitsResponse } from '@silvicom/shared';
import { apiFetch } from '@/lib/api';
import { ApiQueryError } from '@/lib/queryClient';
import { enqueue, newClientId } from '@/data/outbox';
import { BREAKDOWN_REPORT_KIND } from '@/data/handlers';

export const ME_BREAKDOWN_UNITS_KEY = ['me', 'breakdown-units'] as const;

/** The driver's own truck and the trailer on its load, with any open case (`GET /api/me/breakdowns/units`). */
export function useBreakdownUnits(enabled: boolean): UseQueryResult<DriverBreakdownUnitsResponse, Error> {
  return useQuery({
    queryKey: ME_BREAKDOWN_UNITS_KEY,
    enabled,
    queryFn: async ({ signal }) => {
      const res = await apiFetch<DriverBreakdownUnitsResponse>('/api/me/breakdowns/units', { signal });
      if (!res.ok || !res.data) {
        throw new ApiQueryError(res.error?.message ?? 'Could not load your truck.', res.status, res.error?.code);
      }
      return res.data;
    },
  });
}

/** Queue a report: saved on the phone first, sent when there is signal. */
export function useReportBreakdown() {
  return useMutation({
    mutationFn: async (input: { unit_kind: 'truck' | 'trailer'; can_move: boolean | null; note: string | null }) => {
      await enqueue({ id: newClientId(), kind: BREAKDOWN_REPORT_KIND, payload: input });
    },
  });
}
