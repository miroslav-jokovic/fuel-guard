import type { DriverIdleResponse } from '@silvicom/shared';
import { durationWords } from '@/lib/duration';

/**
 * The driver's idle time for their score week (DF-13, S8f), in hours — their row of the office's Idling board, never
 * recomputed. "Avoidable" is the board's own judgement (idle with an alternative: an APU, or the engine off at rest);
 * when it is zero the line does not mention it, so a truck with no alternative is not told it could have done better.
 */
export interface IdleLine {
  title: string;
  subtitle: string;
}

export function idleLine(res: DriverIdleResponse | undefined): IdleLine | null {
  const i = res?.idle;
  if (!i) return null;
  const words = (h: number) => durationWords(h * 60);
  return {
    title: `${words(i.idleH)} idling`,
    subtitle: [
      `${Math.round(i.idlePct)}% of ${words(i.engineOnH)} with the engine on`,
      i.avoidableH > 0 ? `${words(i.avoidableH)} could have been engine-off` : null,
    ].filter(Boolean).join(' · '),
  };
}
