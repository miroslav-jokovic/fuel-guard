import { useState } from 'react';
import { Linking, View, useWindowDimensions } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { messagePreview, sortThreads, threadTitle } from '@silvicom/shared';
import {
  ActionBar,
  AppText,
  Banner,
  Button,
  GroupedList,
  EmptyState,
  IconButton,
  ListDetail,
  Input,
  ListRow,
  OfflineBanner,
  Screen,
  ScreenHeader,
  Section,
  Skeleton,
  SkeletonRows,
} from '@/components';
import { useMarkThreadRead, useMessagesRealtime, useStartThread, useThreads } from '@/features/messages/useMessages';
import { useFeatures } from '@/session/useFeatures';
import { useSession } from '@/session/SessionProvider';
import { DrivingLock } from '@/features/motion/DrivingLock';
import { showsTwoPanes } from '@/lib/windowClass';
import { callRows } from '@/features/calls/callLinesModel';
import { useDriverContext } from '@/session/useDriverContext';
import { ThreadView } from './[id]';

/**
 * Messages inbox (Phase 7, D54/D-PM4). Unread-first thread list; "Message dispatch" starts a new
 * conversation — the server resolves who's on the other end, the driver never picks recipients.
 * Works offline end-to-end: the list renders from the persisted cache and a new conversation rides
 * the outbox.
 */
/** Reading a message is texting under 49 CFR 390.5, so the inbox locks while moving (D-DA5, replacing D58 by name). */
export default function MessagesInbox() {
  return (
    <DrivingLock>
      <MessagesInboxScreen />
    </DrivingLock>
  );
}

function MessagesInboxScreen() {
  const router = useRouter();
  const features = useFeatures();
  const { userId } = useSession();
  const threads = useThreads(features.enabled('messages'));
  const markRead = useMarkThreadRead();
  const startThread = useStartThread();
  // DF-8 (S8c): the lines the office set; none set = no Call section.
  const calls = callRows(useDriverContext().data?.callLines ?? []);
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState('');
  // S4.2: on an expanded window the thread opens beside the inbox instead of over it.
  const twoPanes = showsTwoPanes(useWindowDimensions().width);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const openThread = (threadId: string) =>
    twoPanes ? setSelectedId(threadId) : router.push(`/messages/${threadId}` as never);
  useMessagesRealtime(undefined, features.enabled('messages'));

  if (features.isLoaded && !features.enabled('messages')) return <Redirect href="/home" />;
  if (!features.isLoaded) {
    return (
      <Screen padTop={false}>
        <ScreenHeader title="Messages" onClose={() => router.back()} />
        <Skeleton className="h-15 w-full rounded-xl" />
      </Screen>
    );
  }

  const rows = sortThreads(threads.data?.threads ?? []);
  const showSkeletons = threads.isPending && !threads.data;

  const send = async () => {
    const body = draft.trim();
    if (!body) return;
    const threadId = await startThread.mutateAsync({ body });
    setDraft('');
    setComposing(false);
    openThread(threadId);
  };

  const list = (
    <Screen
      padTop={false}
      flow="sections"
      footer={
        composing ? (
          <ActionBar>
            <View className="flex-row items-end gap-2">
              <View className="flex-1">
                <Input
                  accessibilityLabel="Message dispatch"
                  placeholder="Message dispatch…"
                  value={draft}
                  onChangeText={setDraft}
                  autoFocus
                  returnKeyType="send"
                  onSubmitEditing={() => void send()}
                />
              </View>
              <IconButton
                name="arrow_forward"
                label="Send message"
                variant="white"
                disabled={!draft.trim() || startThread.isPending}
                onPress={() => void send()}
              />
            </View>
            <AppText variant="caption" tone="subtle" className="pb-1 text-center">
              Works offline — it sends when you get signal.
            </AppText>
          </ActionBar>
        ) : (
          <ActionBar>
            <Button label="Message dispatch" size="lg" variant="primary" icon="mail" onPress={() => setComposing(true)} />
          </ActionBar>
        )
      }
    >
      <ScreenHeader display title="Messages" subtitle="You and dispatch" onClose={() => router.back()} />
      <OfflineBanner />

      {threads.isError && !threads.data ? (
        <Section>
          <Banner
            tone="danger"
            message={threads.error.message || 'Could not load messages.'}
            actionLabel="Retry"
            onAction={() => void threads.refetch()}
          />
        </Section>
      ) : null}

      <Section title="Conversations">
        {showSkeletons ? (
          <SkeletonRows count={2} />
        ) : rows.length === 0 && !(threads.isError && !threads.data) ? (
            <EmptyState
              icon="mail"
              title="No messages yet"
              subtitle="Start a conversation below — dispatch sees it on their dashboard."
            />
        ) : (
          <GroupedList>
            {rows.map((t) => (
                <ListRow
                  key={t.id}
                  icon="mail"
                  iconFill={t.unread > 0}
                  disc={t.unread > 0 ? 'info' : undefined}
                  // The sender is who a driver is looking for; the thread title is the fallback.
                  title={t.last_message?.sender_name ?? threadTitle(t, userId ?? '')}
                  subtitle={messagePreview(t.last_message)}
                  onPress={() => openThread(t.id)}
                  selected={twoPanes && t.id === selectedId}
                // Swipe-to-act (V8 plan): opening a conversation already marks it read; this does it without opening.
                swipeAction={t.unread > 0 ? { label: 'Mark read', icon: 'done', onAction: () => markRead.mutate(t.id) } : undefined}
                  right={
                    <View className="items-end gap-1">
                      <AppText variant="caption" tone="subtle" tabular>{shortTime(t.last_message_at)}</AppText>
                      {/* A count in the live cyan, never a pill (Visual 2026 D-DV14, V8). */}
                      {t.unread > 0 ? <AppText variant="caption" weight="semibold" tone="accent" tabular>{`${t.unread} new`}</AppText> : null}
                    </View>
                  }
                />
            ))}
          </GroupedList>
        )}
      </Section>
      {calls.length > 0 ? (
        <Section title="Call">
          <GroupedList>
            {calls.map((c) => (
              <ListRow key={c.key} icon="call" title={c.title} subtitle={c.subtitle} onPress={() => void Linking.openURL(c.url)} />
            ))}
          </GroupedList>
        </Section>
      ) : null}

      {composing ? (
        <Section>
          <Banner tone="info" message="Your message opens a conversation with your fleet’s dispatch team." />
        </Section>
      ) : null}
    </Screen>
  );

  if (!twoPanes) return list;
  return (
    <ListDetail
      list={list}
      detail={selectedId ? <ThreadView key={selectedId} id={selectedId} /> : null}
      emptyIcon="mail"
      emptyTitle="Pick a conversation to read it"
    />
  );
}

function shortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
