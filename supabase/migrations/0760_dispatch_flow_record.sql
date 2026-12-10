-- 0760 — the dispatch workers' flow record: three tables of `loads`, read and written by nothing yet
-- (DISPATCH-WORKERS-PLAN DSW-F1; D-DSW16, D-DSW18, D-DSW19, D-DSW46, D-DSW75, D-DSW95, D-DSW98).
--
-- ── WHAT IT IS ──────────────────────────────────────────────────────────────────────────────────────
-- A dispatch flow (`load_search`, `load_booking`, `truck_planning`) is a worker job that runs small units in a
-- fixed order (§5.7) and writes each unit's run here (D-DSW27). The engine's own run table records the ids of
-- the facts a model read, not their text (E8), so the flows keep their own record, which is the trace:
-- any would-be list or draft can be read back unit by unit, any unit re-run on its stored input, and the
-- time of each unit measured (D-DSW19, U25). D-DSW75 split it in three so that no posting is held twice:
--
--   · dispatch_unit_runs — one row per unit run: its name, version, the hash of its input and of its output,
--     the ids of the rows it read, its answer, when and how long. Metadata only. APPEND-ONLY and PARTITIONED
--     BY MONTH from the first day (D-DSW95; the condition the ops tables were held to, Q-ORC1), kept: what
--     is evidence for the hours rules and the scoring of Shadow is the run, not its payload (D-DSW46).
--   · dispatch_unit_payloads — a unit's input and output by value, stored once per flow run and referred to
--     by hash from the runs, so replay has something to run on (D-DSW46). Kept DAYS, then purged.
--   · dispatch_postings — one row per load posting per read, referred to by id from every unit that reads it.
--     Kept the source's days (D-DSW9). No Build 1 code writes it until DSW-S0 decides what source zero, our
--     own open loads, stores here; an outside source arrives only in Build 3.
--
-- ── WHY THE ANSWER IS ONE OF FIVE ──────────────────────────────────────────────────────────────────
-- A research unit answers a value or `{ unknownWhy }` (D-DSW18, the repair research's shape). A rule or a
-- check answers yes, no or unknown, and Shadow keeps all three so it can score a run both ways (D-DSW98).
-- A unit that threw answers `failed`. `unknown` always carries its reason; nothing else does.
--
-- ── WHO MAY READ IT ─────────────────────────────────────────────────────────────────────────────────
-- Row level security on, no client policy: every client role reads nothing. The dispatch lane writes with
-- the service role and org-filters itself (root CLAUDE.md). It holds hours, driver-file facts and rates
-- (D-DSW57): nothing here is a back door to gated data, because nothing here is reachable from a client.
--
-- ── RETENTION AND RECORDS (scripts/table-modules.json) ──────────────────────────────────────────────
-- Runs: kept; an old month leaves by DETACH, never by DELETE, so append-only stays true (as the ops steps).
-- Payloads and postings: their purge rule is declared with their first writer (DSW-F1's second merge for the
-- payloads, DSW-S0 or DSW-S1 for the postings), because a retention window in the manifest mirrors one IN
-- FORCE in dataRetentionPolicy.ts and the gate refuses a proposal (D-LIFE1).
--
-- ── NO FOREIGN KEY BETWEEN THEM ─────────────────────────────────────────────────────────────────────
-- A run → payload key would stop the payloads' purge while kept runs still name them; a run → posting key
-- the same. The run keeps the hash and the id and survives the row it names: replay of a purged payload
-- answers "no longer held", which is the plan's rule (D-DSW46), not an error.
--
-- ⚠ DEPLOY WINDOW: three new tables, read and written by nothing until a later merge (D-DSW86; new tables are
-- exempt from lint:migration-ordering). Rollback: drop the three tables (dropping a partitioned parent drops
-- its months).

-- ─── Unit runs (partitioned, append-only) ───────────────────────────────────────────────────────────

create table if not exists public.dispatch_unit_runs (
  id uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  flow_key text not null check (flow_key in ('load_search', 'load_booking', 'truck_planning')),
  -- One pass of a flow over one subject (a truck coming free, a document, a load). It groups the pass's
  -- units; it has no table of its own (D-DSW75 is three tables), and the job writes it on every row.
  flow_run_id uuid not null,
  -- The unit's name (D-DSW16), lower snake case like a playbook step; its id in §5 is in the shared contract.
  unit_key text not null check (unit_key ~ '^[a-z][a-z0-9_]{1,62}$'),
  unit_version integer not null check (unit_version >= 1),
  -- sha256 hex of the payloads, stored in dispatch_unit_payloads under the same flow run.
  input_hash text check (input_hash ~ '^[0-9a-f]{64}$'),
  output_hash text check (output_hash ~ '^[0-9a-f]{64}$'),
  -- The stored rows the unit read, by table and id ({ "<table>": ["<id>", …] }): ids only, never their text.
  read_ids jsonb check (read_ids is null or (jsonb_typeof(read_ids) = 'object' and pg_column_size(read_ids) <= 16384)),
  answer text not null check (answer in ('value', 'unknown', 'yes', 'no', 'failed')),
  unknown_why text check (length(unknown_why) between 1 and 300),
  started_at timestamptz not null,
  duration_ms integer not null check (duration_ms >= 0),
  primary key (id, created_at),
  check ((answer = 'unknown') = (unknown_why is not null))
) partition by range (created_at);
create index if not exists dispatch_unit_runs_flow_run_idx on public.dispatch_unit_runs (flow_run_id);
create index if not exists dispatch_unit_runs_org_unit_idx on public.dispatch_unit_runs (org_id, flow_key, unit_key, created_at desc);
alter table public.dispatch_unit_runs enable row level security;
comment on table public.dispatch_unit_runs is
  'DSW-F1 (0760, D-DSW19/75): one row per dispatch flow unit run — name, version, input and output hashes, the ids it read, its answer and time; metadata only. Append-only, partitioned by month, kept. Service-role only.';

-- The ops engine's append-only rule (0691), which names the table it refused: one rule, not a copy.
drop trigger if exists dispatch_unit_runs_append_only on public.dispatch_unit_runs;
create trigger dispatch_unit_runs_append_only before update or delete on public.dispatch_unit_runs
  for each row execute function public.ops_append_only();

-- This month, the default and two ahead now; the daily `month-partitions` job (0759) keeps it ahead after.
select public.ensure_month_partitions('dispatch_unit_runs');

-- ─── Unit payloads (purged after days) ──────────────────────────────────────────────────────────────

-- An `id` of its own: the nightly purge deletes by `id` (dataRetentionRule.ts, strategy "id").
create table if not exists public.dispatch_unit_payloads (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  flow_run_id uuid not null,
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  payload jsonb not null,
  stored_at timestamptz not null default now(),
  -- Stored once per flow run (D-DSW75): a second unit with the same input refers to the same row.
  unique (flow_run_id, hash)
);
create index if not exists dispatch_unit_payloads_org_stored_idx on public.dispatch_unit_payloads (org_id, stored_at);
alter table public.dispatch_unit_payloads enable row level security;
comment on table public.dispatch_unit_payloads is
  'DSW-F1 (0760, D-DSW46/75): a dispatch unit''s input or output by value, once per flow run, referred to by sha256 from dispatch_unit_runs; kept days, purged by dataRetention. Service-role only.';

-- ─── Postings (purged after the source's days) ──────────────────────────────────────────────────────

create table if not exists public.dispatch_postings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- The load source (D-DSW80's adapter key) and that source's own id for the posting.
  source text not null check (source ~ '^[a-z][a-z0-9_]{1,40}$'),
  source_posting_id text not null check (length(source_posting_id) between 1 and 200),
  read_at timestamptz not null default now(),
  posting jsonb not null check (jsonb_typeof(posting) = 'object'),
  -- One row per posting per read (D-DSW75).
  unique (org_id, source, source_posting_id, read_at)
);
create index if not exists dispatch_postings_org_read_idx on public.dispatch_postings (org_id, read_at);
alter table public.dispatch_postings enable row level security;
comment on table public.dispatch_postings is
  'DSW-F1 (0760, D-DSW9/75): one row per load posting per read, referred to by id from dispatch_unit_runs; kept the source''s days. No writer until DSW-S0. Service-role only.';
