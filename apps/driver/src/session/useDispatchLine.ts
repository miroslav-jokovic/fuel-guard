import { Linking } from 'react-native';
import { useDriverContext } from './useDriverContext';

/**
 * The carrier's dispatch line (0709, LOAD-WIZARD-PLAN Q-LW7, owner 2026-12-03: one org-level number in Settings),
 * from the bootstrap. `call` is null when the office has not set one, and every screen then shows no call button:
 * a driver is never handed a guessed number.
 */
export function useDispatchLine(): { number: string | null; call: (() => void) | null } {
  const number = useDriverContext().data?.dispatchPhone ?? null;
  return { number, call: number ? () => void Linking.openURL(`tel:${number}`) : null };
}
