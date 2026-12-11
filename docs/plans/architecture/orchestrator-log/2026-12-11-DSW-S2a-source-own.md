# DSW-S2a, part 4 — RES-8 `source_own`, the load posting contract, and DSW-M0's measurement

Dispatch workers, Build 1, 2026-12-11. No migration. Plan: `../DISPATCH-WORKERS-PLAN.md` §5.2 RES-8, LOG-2,
D-DSW48, D-DSW66, D-DSW80, D-DSW86, D-DSW112, E49. Nothing calls it yet, and nothing a person sees changes.

## Built

1. **`packages/shared/src/dispatch/externalLoadContract.ts`**, owned by RSCH by the coordinator's ruling (Q3,
   2026-12-11). It has two shapes:
   - `LoadPosting` is one read of one source, and is what every RES-8 returns.
   - `ExternalLoad` (`{ postings: LoadPosting[] }`, at least one) is LOG-2's output.

   A posting's key is the one `dispatch_postings` stores (PR 3264): `source` matches `^[a-z][a-z0-9_]{1,40}$`,
   `sourcePostingId` is 1–200 characters, and `readAt` is when it was read. The test holds those limits on both
   edges. Left out until the first outside source fills them: the rate (D-RATE7 for ours, U56 for theirs) and
   the posting's free text. The trailer a load needs is null whenever the source does not state it.
2. **RES-8 `source_own`, the answer** (`packages/shared/src/dispatch/research/sourceOwn.ts`): each open load
   becomes a posting, its stops in order, with McLeod's `lon` given as the contract's `lng`. Unknown only when the
   read failed (§5.2). An empty list is an answer, and a list cut at the loads module's cap says so
   (`truncated`).
   - `equipmentRequired` is always null for our loads. The mirror's `equipment` is the assigned trailer's type,
     not the one the load needs (E49, U65).
   - The load's shapes (`OwnOpenLoad`, `OwnOpenStop`) now live in the shared package. The loads module's
     `UncoveredLoad` and `UncoveredStop` are aliases of them, so the list and the unit read one definition.
3. **RES-8 `source_own`, the read** (`apps/api/src/orchestration/playbooks/dispatch/research/sourceOwn.ts`):
   `listUncoveredLoads`, with a thrown read caught and answered as the unit's unknown. It sits in orchestration
   by D-DSW86, and is not listed in `opsPlaybooks` (D-DSW96).

## One export line for the build (board ruling Q8)

Each lane added its export beside `./dispatch/unit.js` in the root index, so every merge made the other open
dispatch PRs conflict. PR 3321 lost two merge slots to this. The root index now has one line,
`export * from "./dispatch/index.js"`. `dispatch/index.ts` exports each lane's own barrel and is written once.
`dispatch/hours/index.ts` is created holding HOURS' one line, so HOURS' next PR adds to its own file.

## DSW-M0 — the rung minimum and split orders (M42, M43)

Read-only on production, 2026-12-11, through the linked database CLI. Results are in the plan as M42 and M43, and
in U36's row, §17's "Loads a rung needs" and D-DSW72. The coordinator ruled on them that day:
- 13 loads is the minimum on every rung.
- The ladder in Build 1 is the state over a week, then the fleet over a week.
- The pair of states (weekly or over four weeks) and the three-digit postal area were tried and dropped.
- The basis is loaded miles until the DSW-S0 replay.

The weekly query, as run (the four-week and coverage variants change only its last steps):

```sql
-- DSW-M0, read-only: per rung and length band, how far one week's middle rate per mile sits from the next
-- week's, by how many loads the thinner of the two weeks had. Our own loads, 26 full weeks, dated by pickup.
with win as (
  select (date_trunc('week', now() at time zone 'America/Chicago') - interval '26 weeks') as wfrom,
         date_trunc('week', now() at time zone 'America/Chicago') as wto
), base as (
  select l.id, l.customer_code, c.linehaul, c.billed_miles, c.linehaul / c.billed_miles as rpm,
         upper(p.state) o_state, left(p.postal_code, 3) o_zip3, upper(d.state) d_state, left(d.postal_code, 3) d_zip3,
         (coalesce(p.actual_arrival_at, p.appointment_start) at time zone 'America/Chicago') as pickup_local
  from loads l
  join load_charges c on c.load_id = l.id and c.org_id = l.org_id
  join lateral (select * from load_stops s where s.load_id = l.id and s.org_id = l.org_id and s.kind = 'pickup'
                and s.mcleod_removed_at is null order by s.seq limit 1) p on true
  join lateral (select * from load_stops s where s.load_id = l.id and s.org_id = l.org_id and s.kind <> 'pickup'
                and s.mcleod_removed_at is null order by s.seq desc limit 1) d on true
  where l.loaded is true and c.linehaul > 0 and c.billed_miles > 0 and c.order_loaded_movements = 1
), inwin as (
  select b.* from base b, win where b.pickup_local >= win.wfrom and b.pickup_local < win.wto
), rep as (
  -- M13's repeated amount: the same customer paid the same line haul on the same state pair 3+ times within 45 days either side.
  select a.id, count(*) as same_n
  from inwin a join base b on b.customer_code = a.customer_code and b.o_state = a.o_state and b.d_state = a.d_state
    and b.linehaul = a.linehaul and b.pickup_local between a.pickup_local - interval '45 days' and a.pickup_local + interval '45 days'
  where a.customer_code is not null
  group by a.id
), kept as (
  select i.*, date_trunc('week', i.pickup_local) as wk,
    case when billed_miles < 150 then '1 <150' when billed_miles < 300 then '2 150-299' when billed_miles < 500 then '3 300-499'
         when billed_miles < 800 then '4 500-799' else '5 800+' end as band
  from inwin i left join rep r on r.id = i.id where coalesce(r.same_n, 1) < 3
), cells as (
  select 'fleet' rung, 'all' k, band, wk, rpm from kept
  union all select 'o_state', o_state, band, wk, rpm from kept
  union all select 'd_state', d_state, band, wk, rpm from kept
  union all select 'state_pair', o_state || '>' || d_state, band, wk, rpm from kept
  union all select 'o_zip3', o_zip3, band, wk, rpm from kept where o_zip3 is not null
  union all select 'd_zip3', d_zip3, band, wk, rpm from kept where d_zip3 is not null
), cw as (
  select rung, k, band, wk, count(*) n, percentile_cont(0.5) within group (order by rpm) med from cells group by 1, 2, 3, 4
  union all
  select rung, k, 'all', wk, count(*), percentile_cont(0.5) within group (order by rpm) from cells group by 1, 2, 4
), pairs as (
  select a.rung, (a.band = 'all') as unbanded, least(a.n, b.n) as n_min, abs(a.med / b.med - 1) as chg
  from cw a join cw b on b.rung = a.rung and b.k = a.k and b.band = a.band and b.wk = a.wk - interval '1 week'
)
select rung, unbanded,
  case when n_min < 5 then 'a <5' when n_min <= 12 then 'b 5-12' when n_min <= 25 then 'c 13-25' when n_min <= 50 then 'd 26-50' else 'e 51+' end as bucket,
  count(*) as week_pairs,
  round((percentile_cont(0.5) within group (order by chg) * 100)::numeric, 1) as median_change_pct,
  round((percentile_cont(0.75) within group (order by chg) * 100)::numeric, 1) as p75_change_pct
from pairs group by 1, 2, 3 order by 1, 2 desc, 3;
```

## Checked

`vitest` on `packages/shared/src/dispatch`, the new api test and `uncoveredLoads.test.ts`; shared typecheck and
`build:rn`; `lint:boundaries`; eslint on the touched folders; `check-comment-claims`; the api typecheck once.
