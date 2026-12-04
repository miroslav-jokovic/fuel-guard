import { normalisePhone } from '@silvicom/shared';

/**
 * "Refer a driver" (DF-19, S8h): what the form refuses before it queues, by the API's own rules
 * (`driverReferralRequestSchema`: a name of two letters or more, a number a recruiter can dial). Null = may send.
 * No bonus is named anywhere on the screen: the carrier has stated none (X9).
 */
export function referralRefusal(name: string, phone: string): { field: 'name' | 'phone'; message: string } | null {
  if (name.trim().length < 2) return { field: 'name', message: 'Enter their name' };
  if (normalisePhone(phone) === null) return { field: 'phone', message: 'Enter a 10-digit US number, or +country code' };
  return null;
}
