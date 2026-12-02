import { type ReactNode } from 'react';
import { View } from 'react-native';
import { LIST_PANE_DP } from '@/lib/windowClass';
import type { MaterialSymbolName } from '@/theme/materialSymbols.generated';
import { EmptyState } from './EmptyState';

/**
 * List | detail on an expanded window (enterprise plan S4.2, D-DA11). Each pane is a whole `Screen`, so
 * each keeps its own scroll, header, safe areas and pinned footer; the list is held to LIST_PANE_DP and
 * the detail takes the rest. A screen renders this only when `showsTwoPanes(width)` says so; on a
 * compact or medium window the same list pushes the detail route instead, which is why the detail
 * screens are exported as views (`LoadDetailView`, `ThreadView`) that both hosts share.
 *
 * Nothing selected shows a quiet empty state rather than auto-opening the first row: opening a load
 * or a thread has side effects (a thread marks itself read), and a driver did not ask for them.
 */
export function ListDetail({
  list,
  detail,
  emptyIcon,
  emptyTitle,
}: {
  list: ReactNode;
  detail: ReactNode | null;
  emptyIcon: MaterialSymbolName;
  emptyTitle: string;
}) {
  return (
    <View className="flex-1 flex-row bg-canvas">
      <View style={{ width: LIST_PANE_DP }} className="border-r border-edge-subtle">
        {list}
      </View>
      <View className="flex-1">
        {detail ?? (
          <View className="flex-1 items-center justify-center px-6">
            <EmptyState icon={emptyIcon} title={emptyTitle} />
          </View>
        )}
      </View>
    </View>
  );
}
