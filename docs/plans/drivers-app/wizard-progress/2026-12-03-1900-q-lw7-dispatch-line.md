# 2026-12-03 — Q-LW7 ruled (a): the dispatch line; Q-LW6 ruled (a) now, (b) next

- 0709 (#2964): `organizations.dispatch_phone_e164`, E.164 check, nullable.
- Settings › Organization gets "Dispatch line" (`dispatch_phone`, normalised by the shared `normalisePhone`; a number
  it cannot dial is refused, empty clears it). `/api/me/driver` carries `dispatchPhone` (optional in the client
  contract, deploy skew). Driver `useDispatchLine()`; the placard "waiting" and "sent back" banners get "Call dispatch"
  when the line is set, no button when it is not.
- Q-LW6: the clear's Subpart H attestation stands for dispatchers; office hazmat training records are next.
- Tests: api `settingsWrites.test.ts` (+1), shared `driverContract.test.ts` (+1).
