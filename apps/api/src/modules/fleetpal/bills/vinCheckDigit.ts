/**
 * Does a VIN's ninth character agree with the other sixteen? (49 CFR 565.15(c): letters transliterated, each
 * position weighted 8 7 6 5 4 3 2 10 · 9 8 7 6 5 4 3 2, the sum mod 11, ten written `X`.)
 *
 * Rung 2 of the bill matcher (REPAIR-WORKER-PLAN D-RW5) trusts a VIN only when this holds: a read that dropped
 * one character fails it unless the two characters transliterate to the same value (A and J are both 1): every
 * weight but position 9's is between 2 and 10, so a changed value changes the sum by a multiple of a number that
 * shares no factor with 11. So a misread VIN is refused here instead of being tried against the fleet. FleetPal itself validates the check digit on every
 * unit it stores (`fileSubjectMatch.ts`), so a VIN that fails cannot be one of its units anyway — this only
 * makes the refusal say why. North American VINs only (the corpus's `NORTH_AMERICA`, RW-B0); I, O and Q
 * never appear in a VIN and fail here.
 */
const VALUES: Readonly<Record<string, number>> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8,
  J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
};
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2] as const;

export function vinCheckDigitHolds(vin: string): boolean {
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    const ch = vin[i]!;
    const value = /\d/.test(ch) ? Number(ch) : VALUES[ch]!;
    sum += value * WEIGHTS[i]!;
  }
  const check = sum % 11;
  return vin[8] === (check === 10 ? "X" : String(check));
}
