import { useMemo } from 'react';
import { View } from 'react-native';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  AppText,
  Banner,
  EmptyState,
  GroupedList,
  Icon,
  ListRow,
  OfflineBanner,
  Screen,
  ScreenHeader,
  Section,
  Skeleton,
  TEXT_TONE_CLASS,
  TONE_SOFT,
  type Tone,
} from '@/components';
import type { MaterialSymbolName } from '@/theme/materialSymbols.generated';
import { driverPlacardView, type DriverPlacardView } from '@silvicom/shared';
import { apiFetch } from '@/lib/api';
import { useFeatures } from '@/session/useFeatures';
import { useDispatchLine } from '@/session/useDispatchLine';

interface Citation { cfr: string; interpretation?: string }
interface Finding { ruleId: string; tier: string; message: string; citations: Citation[] }
interface RunView { outcome: string; findings: Finding[]; flags: string[]; verdict: unknown }

function parseRuns(rows: readonly unknown[]): RunView | null {
  const latest = rows[0] as Record<string, unknown> | undefined;
  if (!latest) return null;
  const verdict = (latest.verdict ?? {}) as Record<string, unknown>;
  const eligibility = (verdict.eligibility ?? {}) as Record<string, unknown>;
  const blocks = Array.isArray(eligibility.blocks) ? (eligibility.blocks as Finding[]) : [];
  const segregation = Array.isArray(verdict.segregation) ? (verdict.segregation as Finding[]) : [];
  const flags = Array.isArray(latest.flags) ? (latest.flags as string[]) : [];
  const outcome = typeof latest.outcome === 'string' ? latest.outcome : 'pending';
  return { outcome, findings: [...blocks, ...segregation], flags, verdict: latest.verdict ?? null };
}

const OUTCOME: Record<string, { tone: Tone; word: string; icon: MaterialSymbolName; message: string }> = {
  cleared: { tone: 'success', word: 'Cleared', icon: 'check_circle', message: 'This load passed the compliance check.' },
  analysis_green: { tone: 'success', word: 'Cleared', icon: 'check_circle', message: 'This load passed the compliance check.' },
  rejected: { tone: 'danger', word: 'Rejected', icon: 'error', message: 'Review the findings before moving this load.' },
  needs_review: { tone: 'warning', word: 'In review', icon: 'hourglass_empty', message: 'A compliance reviewer is finalizing this check.' },
  pending: { tone: 'info', word: 'Analyzing', icon: 'hourglass_empty', message: 'Analyzing your BOL · this page updates automatically.' },
};
const PENDING = OUTCOME.pending!;
const TERMINAL = new Set(['cleared', 'analysis_green', 'rejected']);
const PLACARD_SETTLED = new Set(['cleared', 'rejected', 'cancelled', 'superseded']);

export default function HazmatVerdictScreen() {
  const { loadId } = useLocalSearchParams<{ loadId: string }>();
  const router = useRouter();
  const features = useFeatures();
  const hazmatEnabled = features.enabled('hazmat.capture');
  const query = useQuery({
    queryKey: ['me', 'hazmat', loadId, 'runs'],
    enabled: hazmatEnabled && Boolean(loadId),
    queryFn: async ({ signal }): Promise<unknown[]> => {
      const response = await apiFetch<{ rows: unknown[] }>(`/api/me/hazmat/loads/${loadId}/runs`, { signal });
      if (!response.ok || !response.data) throw new Error(response.error?.message ?? 'Could not load the verdict');
      return response.data.rows;
    },
    refetchInterval: (state): number | false => {
      const view = parseRuns(state.state.data ?? []);
      return view && TERMINAL.has(view.outcome) ? false : 3000;
    },
  });

  // The record's status, not the run's outcome, says whether a person approved it (W6d): a flagged run stays
  // `flagged` after the dispatcher clears the record, so the outcome alone never tells the driver "placard now".
  const status = useQuery({
    queryKey: ['me', 'hazmat', loadId, 'record'],
    enabled: hazmatEnabled && Boolean(loadId),
    queryFn: async ({ signal }): Promise<string> => {
      const response = await apiFetch<{ load: { status: string } }>(`/api/me/hazmat/loads/${loadId}`, { signal });
      if (!response.ok || !response.data) throw new Error(response.error?.message ?? 'Could not load the check');
      return response.data.load.status;
    },
    refetchInterval: (state): number | false => (PLACARD_SETTLED.has(state.state.data ?? '') ? false : 5000),
  });

  const view = useMemo(() => (query.data ? parseRuns(query.data) : null), [query.data]);
  const placards = useMemo(
    () => (status.data && view ? driverPlacardView(status.data, view.verdict) : null),
    [status.data, view],
  );
  const meta = OUTCOME[view?.outcome ?? 'pending'] ?? PENDING;

  if (features.isLoaded && !hazmatEnabled) return <Redirect href="/home" />;
  if (!features.isLoaded) {
    return (
      <Screen padTop={false} flow="sections">
        <ScreenHeader title="Compliance verdict" onBack={() => router.back()} />
        <Skeleton className="h-28 w-full rounded-xl" />
      </Screen>
    );
  }

  return (
    <Screen padTop={false} flow="sections">
      <ScreenHeader display title="BOL check" onBack={() => router.back()} />
      <OfflineBanner />
      {query.isError && !query.data ? (
        <Banner
          tone="danger"
          message={query.error.message || 'Could not load the compliance verdict.'}
          actionLabel="Retry"
          onAction={() => void query.refetch()}
        />
      ) : query.isLoading ? (
        <Skeleton className="h-28 w-full rounded-xl" />
      ) : !view ? (
        <EmptyState title="Analyzing" subtitle="The compliance check updates automatically after your BOL syncs." />
      ) : (
        <>
          {/* The verdict is the screen: a driver opening this wants one word before any detail,
              and a thin status strip made "Rejected" the same weight as "2 pending". */}
          {/* The verdict is the screen (Visual 2026 V7): one word in its state colour with its glyph,
              before any detail. No card and no tinted disc around it (D-DV5, D-DV7). */}
          <Section>
            <View className="flex-row items-center gap-3">
              <Icon name={meta.icon} size={32} fill className={TEXT_TONE_CLASS[TONE_SOFT[meta.tone].textTone]} />
              <AppText variant="screenTitle" tone={TONE_SOFT[meta.tone].textTone} accessibilityRole="header">{meta.word}</AppText>
            </View>
            <AppText variant="body" tone="secondary">{meta.message}</AppText>
          </Section>
          {placards ? <PlacardSection view={placards} /> : null}
          {view.findings.length > 0 ? (
            <Section title="Findings">
              <GroupedList>
                {view.findings.map((finding, index) => (
                  <ListRow
                    key={`${finding.ruleId}-${index}`}
                    icon="warning"
                    disc="caution"
                    title={finding.message}
                    subtitle={finding.citations.length > 0 ? finding.citations.map((citation) => citation.cfr).join(' · ') : undefined}
                  />
                ))}
              </GroupedList>
            </Section>
          ) : null}
          {view.findings.length === 0 && view.flags.length > 0 ? (
            <Section title="Review flags">
              <GroupedList>
                {view.flags.map((flag, index) => (
                  <ListRow key={`${flag}-${index}`} icon="info" disc="info" title={flag} />
                ))}
              </GroupedList>
            </Section>
          ) : null}
        </>
      )}
    </Screen>
  );
}

/**
 * What to put on the truck (LOAD-WIZARD-PLAN W6d, D-LW7). Placards appear only once a person approved the record;
 * before that the driver is told who it waits on, never shown an unchecked proposal to copy (D-LW2.7).
 */
function PlacardSection({ view }: { view: DriverPlacardView }) {
  // D-LW8 / Q-LW7: while placards wait or were sent back, dispatch is one tap away — when the office set its line.
  const dispatch = useDispatchLine();
  const callProps = dispatch.call ? { actionLabel: 'Call dispatch', onAction: dispatch.call } : {};
  if (view.kind === 'closed' || view.kind === 'analyzing') return null;
  if (view.kind === 'waiting_approval') {
    return <Banner tone="info" message="Waiting for your dispatcher to approve the placards. Don't placard yet." {...callProps} />;
  }
  if (view.kind === 'sent_back') {
    return <Banner tone="danger" message="Your dispatcher sent the placards back. Call dispatch before you leave." {...callProps} />;
  }
  if (view.placards.length === 0) {
    return (
      <Section title="Placards">
        <AppText variant="body">No placards required for this load.</AppText>
      </Section>
    );
  }
  return (
    <Section title="Put on all four sides">
      <GroupedList>
        {view.placards.map((p) => (
          <ListRow key={p.label} icon="warning" disc="caution" title={p.label} subtitle="Front, back and both sides" />
        ))}
        {view.idNumbers.map((d) => (
          <ListRow key={`id-${d.idNumber}`} icon="badge" disc="info" title={`UN/NA ${d.idNumber}`} subtitle={`Show it ${d.where}`} />
        ))}
        {view.marks.map((m) => (
          <ListRow key={`mark-${m}`} icon="info" disc="info" title={m} subtitle="Mark" />
        ))}
      </GroupedList>
    </Section>
  );
}

