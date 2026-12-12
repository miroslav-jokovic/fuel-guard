import { Pressable, View, useWindowDimensions } from 'react-native';
import { AppText, TEXT_TONE_CLASS } from './AppText';
import { haptics } from '@/lib/haptics';
import { Icon } from './Icon';
import { TONE_ICON, TONE_SOFT, type Tone } from './tone';
import { layout } from '@/theme/tokens';
import type { MaterialSymbolName } from '@/theme/materialSymbols.generated';

/**
 * Compact status strip with a full-size optional action. At the largest text sizes (`largeTextBreakpoint`, the
 * same line `SegmentedControl` turns into a list at) the action moves UNDER the message: side by side, the action's
 * label took the whole row and the message shrank to nothing — the D-RW83 "Text BREAKDOWN" banner showed only its
 * button, broken mid-word, and none of the words with the number (simulator check for PR 3319, 2026-12-11).
 */
export function Banner({
  tone = 'info',
  message,
  icon,
  actionLabel,
  onAction,
}: {
  tone?: Tone;
  message: string;
  icon?: MaterialSymbolName;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const { fontScale } = useWindowDimensions();
  const actionable = Boolean(actionLabel && onAction);
  const stacked = actionable && fontScale >= layout.largeTextBreakpoint;
  const iconNode = <Icon name={icon ?? TONE_ICON[tone]} size={18} className={TEXT_TONE_CLASS[TONE_SOFT[tone].textTone]} />;
  const words = <AppText variant="supporting" tone={TONE_SOFT[tone].textTone} className="flex-1">{message}</AppText>;
  return (
    <View
      className={`min-h-11 rounded-lg px-3 py-2 ${stacked ? 'gap-1' : 'flex-row items-center gap-3'} ${TONE_SOFT[tone].bg}`}
      // `accessible={!actionable}` made the ONE kind of banner that matters — an error with a
      // recovery action — the one kind VoiceOver never announced, because `accessibilityLiveRegion`
      // is Android-only. The container announces itself and its children stay reachable.
      accessible={false}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      {stacked ? (
        <View className="flex-row items-start gap-3">
          {iconNode}
          {words}
        </View>
      ) : (
        <>
          {iconNode}
          {words}
        </>
      )}
      {actionLabel && onAction ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          // px-3, not px-1: this is the recovery tap, and it sat as a ~40pt strip at the screen
          // edge. Haptic to match every other pressable in the app — a driver in a dead zone needs
          // to know the tap landed.
          onPress={() => {
            haptics.select();
            onAction();
          }}
          className={`min-h-12 justify-center ${stacked ? 'self-start' : 'px-3'}`}
        >
          <AppText variant="action" tone={TONE_SOFT[tone].textTone}>{actionLabel}</AppText>
        </Pressable>
      ) : null}
    </View>
  );
}
