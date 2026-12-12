import { Linking, Platform } from 'react-native';
import { useDriverContext } from './useDriverContext';
import { breakdownTextUrl } from '@/features/breakdown/breakdownModel';

/**
 * The driver line, for texting `BREAKDOWN` (D-RW83 slice 2; MAIN v12: taught in the app, never in the HELP reply,
 * whose words are in the toll-free number's verified filing). From the bootstrap — the server's own sender number,
 * never a copy — so `text` is null when the line cannot be texted, and the screen then shows no texting line.
 */
export function useBreakdownTextLine(): { number: string | null; text: (() => void) | null } {
  const number = useDriverContext().data?.textLine ?? null;
  return { number, text: number ? () => void Linking.openURL(breakdownTextUrl(number, Platform.OS)) : null };
}
