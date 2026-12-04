import { useRouter } from 'expo-router';
import { AppText, GroupedList, ListRow, Screen, ScreenHeader, Section, useToast } from '@/components';
import { DrivingLock } from '@/features/motion/DrivingLock';
import { myPaperRows, sentMessage } from '@/features/myPapers/myPapersModel';
import { useSendMyPaper } from '@/features/myPapers/useSendMyPaper';
import { haptics } from '@/lib/haptics';

/**
 * My papers (DRIVER-APP-ENTERPRISE-PLAN DF-14, S8g DOC3; owner ruling Q-DA4 2026-12-04): a driver sends a new
 * medical card or a renewed CDL from the truck instead of bringing it to the office. The page is scanned in the
 * app's one scanner, queued like every other send, and lands in Safety's review queue ("Sent by drivers", DOC2).
 * It is not the record until Safety files it: a filed card outranks the McLeod and Med-Stop dates, so a person
 * checks it first. Framing a page is photo capture, so the screen locks while moving (D-DA5).
 *
 * Reached from More, which every driver has — not only from Documents, which exists only where hazmat capture is on.
 */
export default function MyPapers() {
  return (
    <DrivingLock>
      <MyPapersScreen />
    </DrivingLock>
  );
}

function MyPapersScreen() {
  const router = useRouter();
  const toast = useToast();
  const send = useSendMyPaper();

  return (
    <Screen padTop={false}>
      <ScreenHeader display title="My papers" onClose={() => router.back()} />
      <Section>
        <AppText variant="supporting" tone="secondary">
          Renewed your medical card or CDL? Send a photo from here. Safety checks it and puts it in your file.
        </AppText>
      </Section>
      <Section>
        <GroupedList>
          {myPaperRows().map((row) => (
            <ListRow
              key={row.kind}
              icon={row.icon}
              title={row.title}
              subtitle={row.subtitle}
              disabled={send.isPending}
              onPress={() => {
                void send.mutateAsync(row.kind).then((out) => {
                  if (out.sent) {
                    haptics.success();
                    toast.show(sentMessage(row.kind));
                  } else if (out.reason === 'error') {
                    toast.show(out.message ?? 'That page could not be scanned. Try again.');
                  }
                });
              }}
            />
          ))}
        </GroupedList>
      </Section>
    </Screen>
  );
}
