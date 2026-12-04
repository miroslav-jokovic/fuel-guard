import { useState } from 'react';
import { useRouter } from 'expo-router';
import { ActionBar, AppText, Button, Field, Input, Screen, ScreenHeader, Section, useToast } from '@/components';
import { DrivingLock } from '@/features/motion/DrivingLock';
import { referralRefusal } from '@/features/referrals/referralModel';
import { useReferDriver } from '@/features/referrals/useReferDriver';
import { haptics } from '@/lib/haptics';

/**
 * "Refer a driver" (DRIVER-APP-ENTERPRISE-PLAN DF-19, S8h): a name, a number and an optional word about them, into
 * recruiting's lead queue as a referral from this driver. Typing is texting under 49 CFR 390.5, so the screen locks
 * while moving (D-DA5). No bonus is promised: the carrier has stated none (X9).
 */
export default function Refer() {
  return (
    <DrivingLock>
      <ReferScreen />
    </DrivingLock>
  );
}

function ReferScreen() {
  const router = useRouter();
  const toast = useToast();
  const refer = useReferDriver();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const refusal = referralRefusal(name, phone);

  const send = async () => {
    setTried(true);
    if (refusal) return;
    await refer.mutateAsync({ full_name: name.trim(), phone: phone.trim(), note: note.trim() || null });
    haptics.success();
    toast.show(`Thanks — a recruiter will call ${name.trim()}`);
    router.back();
  };

  return (
    <Screen
      padTop={false}
      footer={
        <ActionBar>
          <Button label="Send to recruiting" size="lg" variant="primary" loading={refer.isPending} onPress={() => void send()} />
        </ActionBar>
      }
    >
      <ScreenHeader display title="Refer a driver" onClose={() => router.back()} />
      <Section>
        <AppText variant="supporting" tone="secondary">
          Know someone who should drive with us? Recruiting calls them and says you sent them.
        </AppText>
      </Section>
      <Section>
        <Field label="Their name" error={tried && refusal?.field === 'name' ? refusal.message : undefined}>
          <Input value={name} onChangeText={setName} autoCapitalize="words" textContentType="name" invalid={tried && refusal?.field === 'name'} />
        </Field>
        <Field label="Their phone" error={tried && refusal?.field === 'phone' ? refusal.message : undefined}>
          <Input value={phone} onChangeText={setPhone} keyboardType="phone-pad" textContentType="telephoneNumber" placeholder="(312) 555-0100" invalid={tried && refusal?.field === 'phone'} />
        </Field>
        <Field label="Anything recruiting should know" hint="Optional — e.g. what they drive, when to call">
          <Input value={note} onChangeText={setNote} multiline maxLength={1000} />
        </Field>
      </Section>
    </Screen>
  );
}
