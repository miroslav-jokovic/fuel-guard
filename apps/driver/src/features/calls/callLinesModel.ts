/**
 * The driver's one-tap call rows (DRIVER-APP-ENTERPRISE-PLAN DF-8, S8c): exactly the lines the office set on Settings ›
 * Organization (`callLines` on the bootstrap, `ORG_CALL_LINES` order), each dialled as stored. A line the office left
 * blank has no row — a driver is never handed a guessed number.
 */
export interface CallRow {
  key: string;
  title: string;
  subtitle: string;
  url: string;
}

/** "+13125550100" → "(312) 555-0100"; any other country's number is shown as stored. */
export function phoneWords(e164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

export function callRows(lines: readonly { key: string; label: string; phone: string }[]): CallRow[] {
  return lines.map((l) => ({ key: l.key, title: `Call ${l.label.toLowerCase()}`, subtitle: phoneWords(l.phone), url: `tel:${l.phone}` }));
}
