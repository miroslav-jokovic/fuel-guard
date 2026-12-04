# 2026-12-04 — S8a, DF-11 Report a breakdown (Q-DA3 (a), owner ruling 2026-12-04)

- **Built on RS5b** (#3001, the breakdown case's routes). Today gains "Report a breakdown", shown only while module
  `roadrepair` is on, so it is dark everywhere today.
- **Which unit:** the truck the roster assigns the driver (`vehicles.assigned_driver_id`; no driver holds two in
  production, 12-04), or the trailer on the load that truck hauls now (`readTruckLoadTrailer`, D-TL1; it now also
  returns the trailer's id and unit number). Not the GPS pairing: 40 trucks are paired to more than one trailer. The phone
  never sends a unit id.
- **What it writes:** `open_breakdown` stamped `driver_app`. A new case gets one `described` event (can it move, the
  driver's words). A unit that already has an open case gets a `note` instead, because `described` would overwrite what
  the office wrote. The outbox id is in the event, so a resend writes nothing.
- **Deviation from the plan's slot:** Q-DA3 named the stop screen's "At this stop". The row is on Today instead, because a
  truck breaks down between stops as often as at one.
- **Not built:** damage/shortage and refused load (Q-DA3 (c), their own plan). No office page lists cases yet
  (Breakdowns pages are a later repair slice), and no `breakdown_opened` notification exists (RS9a). So the module must stay
  off until both exist, or a driver's report reaches nobody.
