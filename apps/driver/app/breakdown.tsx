import { useState } from 'react';
import { useRouter } from 'expo-router';
import {
  ActionBar,
  AppText,
  Banner,
  Button,
  Field,
  GroupedList,
  Input,
  ListRow,
  Screen,
  ScreenHeader,
  Section,
  SegmentedControl,
  useToast,
} from '@/components';
import { DrivingLock } from '@/features/motion/DrivingLock';
import { breakdownTextLine, canMoveValue, unitChoices, type CanMove } from '@/features/breakdown/breakdownModel';
import { phoneWords } from '@/features/calls/callLinesModel';
import { useBreakdownTextLine } from '@/session/useBreakdownTextLine';
import { useBreakdownUnits, useReportBreakdown } from '@/features/breakdown/useBreakdown';
import { useModules } from '@/session/useModules';
import { haptics } from '@/lib/haptics';

/**
 * "Report a breakdown" (DRIVER-APP-ENTERPRISE-PLAN S8a, DF-11; Q-DA3 (a)). The driver picks their truck or the trailer
 * on its load, says whether it can still move, and may add a few words; the office's breakdown case opens (or the
 * report joins the one it has). Typing is texting under 49 CFR 390.5, so the screen locks while moving (D-DA5).
 */
export default function Breakdown() {
  return (
    <DrivingLock>
      <BreakdownScreen />
    </DrivingLock>
  );
}

function BreakdownScreen() {
  const router = useRouter();
  const toast = useToast();
  const { has } = useModules();
  const textLine = useBreakdownTextLine();
  const units = useBreakdownUnits(has('roadrepair'));
  const report = useReportBreakdown();
  const choices = unitChoices(units.data);
  const [kind, setKind] = useState<'truck' | 'trailer'>('truck');
  const [canMove, setCanMove] = useState<CanMove>('unsure');
  const [note, setNote] = useState('');
  const chosen = choices.find((c) => c.kind === kind) ?? choices[0];

  const send = async () => {
    if (!chosen) return;
    await report.mutateAsync({ unit_kind: chosen.kind, can_move: canMoveValue(canMove), note: note.trim() || null });
    haptics.success();
    toast.show(chosen.caseLine ? 'Added to the open breakdown' : 'Breakdown reported — the office will call you');
    router.back();
  };

  return (
    <Screen
      padTop={false}
      footer={
        <ActionBar>
          <Button label="Report breakdown" size="lg" variant="primary" disabled={!chosen} loading={report.isPending} onPress={() => void send()} />
        </ActionBar>
      }
    >
      <ScreenHeader display title="Report a breakdown" onClose={() => router.back()} />
      <Section>
        <AppText variant="supporting" tone="secondary">If anyone is hurt or in danger, call 911 first.</AppText>
      </Section>
      {/* D-RW83 (MAIN v12): the one place the app teaches texting BREAKDOWN — the HELP reply's words stay as filed. Shown
          only when the bootstrap names the driver line; a driver is never handed a guessed number. */}
      {textLine.number && textLine.text ? (
        <Section>
          <Banner tone="info" message={breakdownTextLine(phoneWords(textLine.number))} actionLabel="Text BREAKDOWN" onAction={textLine.text} />
        </Section>
      ) : null}
      {units.isError ? (
        <Section>
          <Banner tone="danger" message={`Could not load your truck. ${units.error.message}`} />
        </Section>
      ) : choices.length === 0 && !units.isPending ? (
        <Section>
          <Banner tone="warning" message="No truck is assigned to you. Call dispatch to report the breakdown." />
        </Section>
      ) : (
        <>
          <Section title="What broke down">
            {choices.length > 1 ? (
              <SegmentedControl options={choices.map((c) => ({ label: c.label, value: c.kind }))} value={chosen?.kind ?? 'truck'} onChange={setKind} />
            ) : null}
            {chosen ? (
              <GroupedList>
                <ListRow icon="report" title={chosen.label} subtitle={chosen.caseLine ?? 'No open breakdown yet'} />
              </GroupedList>
            ) : null}
          </Section>
          <Section title="Can it still move?">
            <SegmentedControl
              options={[
                { label: 'Yes', value: 'yes' },
                { label: 'No', value: 'no' },
                { label: 'Not sure', value: 'unsure' },
              ]}
              value={canMove}
              onChange={setCanMove}
            />
          </Section>
          <Section>
            <Field label="What happened" hint="Optional — e.g. warning lights, smoke, flat tire">
              <Input value={note} onChangeText={setNote} multiline maxLength={500} />
            </Field>
          </Section>
        </>
      )}
    </Screen>
  );
}
