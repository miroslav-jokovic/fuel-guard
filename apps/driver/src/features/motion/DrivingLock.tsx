import type { ReactNode } from 'react';
import { View } from 'react-native';
import { AppText, Button, Icon } from '@/components';
import { lockCopy } from './motionModel';
import { useMotion } from './useMotion';

/**
 * What a locked surface shows while the truck moves (D-DA5, D58): "Pull over to finish this", with the
 * "I've parked" tap that is never a dead end, and "Turn on location" when the lock cannot see the GPS.
 *
 * `cover` (a whole screen: messages, the scanner, the hazmat step) draws OVER the screen rather than
 * replacing it, so the screen keeps its state — a half-typed reply or a scan's pages survive a red light —
 * and hides it from sight and from the screen reader, because reading is locked too (390.5 counts reading
 * text as texting). `inline` (one field: the odometer, the Stop screen's capture) replaces just that part.
 */
export function DrivingLock({ children, mode = 'cover' }: { children: ReactNode; mode?: 'cover' | 'inline' }) {
  const motion = useMotion();
  if (mode === 'inline') return motion.locked ? <LockCard /> : <>{children}</>;
  return (
    <View className="flex-1">
      <View className="flex-1" importantForAccessibility={motion.locked ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={motion.locked}>
        {children}
      </View>
      {motion.locked ? (
        <View className="absolute inset-0 items-center justify-center bg-canvas px-6" accessibilityViewIsModal>
          <LockCard />
        </View>
      ) : null}
    </View>
  );
}

/** The card itself, also used by a screen that locks only its action (the Stop screen footer). */
export function LockCard() {
  const motion = useMotion();
  const copy = lockCopy(motion);
  return (
    <View className="w-full items-center gap-3 py-4" accessibilityLiveRegion="polite">
      <Icon name="local_shipping" size={28} className="text-ink-muted" />
      <AppText variant="navigationTitle" className="text-center" accessibilityRole="header">{copy.title}</AppText>
      <AppText variant="supporting" tone="muted" className="text-center">{copy.body}</AppText>
      {motion.reason === 'moving' || motion.reason === 'settling' ? null : (
        <View className="w-full gap-2 pt-1">
          <Button label="I've parked" variant="primary" size="lg" haptic="success" onPress={motion.attest} />
          {motion.source === 'no_permission' ? (
            <Button label="Turn on location" variant="secondary" onPress={() => void motion.requestPermission()} />
          ) : null}
        </View>
      )}
    </View>
  );
}
