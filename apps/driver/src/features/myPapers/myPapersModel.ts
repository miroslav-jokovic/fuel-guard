import { DRIVER_DOCUMENT_KINDS, type DriverDocumentKind } from '@silvicom/shared';

/**
 * "My papers" (DRIVER-APP-ENTERPRISE-PLAN DF-14, S8g DOC3): the two papers a driver renews and the office must have —
 * the DOT medical card and a renewed CDL. Kept here so `apps/driver/tests/my-papers-model.test.ts` can pin the words.
 *
 * The list is the shared `DRIVER_DOCUMENT_KINDS`, never a second list: a kind the server does not take cannot be
 * offered. Each says what happens next, because a photo is not yet the record — Safety checks it first (Q-DA4).
 */
export interface MyPaperRow {
  kind: DriverDocumentKind;
  title: string;
  subtitle: string;
  icon: 'health_and_safety' | 'badge';
}

const WORDS: Record<DriverDocumentKind, Omit<MyPaperRow, 'kind'>> = {
  medical_card: { title: 'Send a new medical card', subtitle: 'After your DOT physical. The whole card, front side.', icon: 'health_and_safety' },
  cdl: { title: 'Send a renewed CDL', subtitle: 'The front of the new licence, with its expiry date.', icon: 'badge' },
};

export const myPaperRows = (): MyPaperRow[] => DRIVER_DOCUMENT_KINDS.map((kind) => ({ kind, ...WORDS[kind] }));

/** The toast after a send. Saved on the phone first; "sent" would overstate it while there is no signal. */
export const sentMessage = (kind: DriverDocumentKind): string =>
  `${kind === 'medical_card' ? 'Medical card' : 'CDL'} saved — it goes to Safety to check, as soon as there is signal`;
