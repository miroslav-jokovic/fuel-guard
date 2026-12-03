import { useState } from 'react';
import { useRouter } from 'expo-router';
import { FOLLOW_UP_CATEGORY_LABELS, type DriverMessageChoice } from '@silvicom/shared';
import {
  AppText,
  Banner,
  GroupedList,
  OfflineBanner,
  Screen,
  ScreenHeader,
  Section,
  Skeleton,
  ToggleRow,
} from '@/components';
import { DrivingLock } from '@/features/motion/DrivingLock';
import { useMessageChoices, useSetMessageChoice } from '@/features/messages/useMessageChoices';
import { haptics } from '@/lib/haptics';

/**
 * Company messages (D-ORC37): which kinds of message the company may send this driver — idling reminders,
 * maintenance, safety, compliance, route — each on or off, in this app AND by text. The kinds are the office's
 * case categories (`FOLLOW_UP_CATEGORIES`) under the office's own names; there is no second list here.
 *
 * WHY NOT ON NOTIFICATION SETTINGS. Those switches are push mutes: a muted category still arrives in the
 * inbox, quietly, and only on the app. These stop the message itself, on every channel, and are recorded as
 * the driver's word (`driver_message_optouts`), which a text's START never lifts. One screen holding both
 * would make two different promises look like one switch.
 *
 * Locked while the truck moves (D-DA5): changing what the company may send is not a thing to do at speed.
 */
export default function MessageSettingsScreen() {
  return (
    <DrivingLock>
      <MessageSettings />
    </DrivingLock>
  );
}

function subtitleFor(choice: DriverMessageChoice): string | undefined {
  if (choice.receiving) return undefined;
  return choice.stoppedBy === 'text' ? 'Stopped when you replied STOP to a text' : 'Stopped';
}

function MessageSettings() {
  const router = useRouter();
  const q = useMessageChoices();
  const setChoice = useSetMessageChoice();
  const [error, setError] = useState<string | null>(null);

  const toggle = async (choice: DriverMessageChoice, receive: boolean) => {
    if (!q.data) return;
    setError(null);
    try {
      await setChoice.mutateAsync({
        driverId: q.data.driverId,
        category: choice.category,
        state: receive ? 'resumed' : 'opted_out',
      });
      haptics.select();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save your choice.');
    }
  };

  return (
    <Screen padTop={false} flow="sections">
      <ScreenHeader display title="Company messages" subtitle="What the company may send you" onClose={() => router.back()} />
      <OfflineBanner />

      {q.isError && !q.data ? (
        <Section>
          <Banner
            tone="danger"
            message={q.error.message || 'Could not load your message settings.'}
            actionLabel="Retry"
            onAction={() => void q.refetch()}
          />
        </Section>
      ) : null}

      <Section title="Send me">
        {error ? <Banner tone="danger" message={error} /> : null}
        {!q.data ? (
          // A switch drawn before the read would show every kind ON, which is false for a driver who stopped one.
          q.isError ? null : <Skeleton className="w-full rounded-xl" style={{ height: 280 }} />
        ) : (
          <GroupedList>
            {q.data.choices.map((choice) => (
              <ToggleRow
                key={choice.category}
                title={FOLLOW_UP_CATEGORY_LABELS[choice.category]}
                subtitle={subtitleFor(choice)}
                value={choice.receiving}
                disabled={setChoice.isPending}
                onValueChange={(receive) => { void toggle(choice, receive); }}
              />
            ))}
          </GroupedList>
        )}
        <AppText variant="caption" tone="subtle" className="pb-2 text-center">
          These apply in this app and by text. Replying STOP to a text also stops every text from the company line
          until you reply START.
        </AppText>
      </Section>
    </Screen>
  );
}
