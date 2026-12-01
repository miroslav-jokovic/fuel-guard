-- 0682 — The Breakdowns module switch (REPAIR-SEARCH-PLAN.md §9.4, D-S360-9)
--
-- `org_modules` belongs to the `org` module, so widening its CHECK is its own migration rather than part of
-- 0681's breakdown tables (`lint:table-writers` holds one module per migration).
--
-- A module of its own, `roadrepair`, off until the platform console turns it on for a carrier: the shadow and
-- pilot run on one carrier first, and switching it off hides every Breakdowns screen again. The CHECK is
-- widened in the same merge as `MODULE_KEYS` (`moduleKeysCheck.test.ts` holds the two equal). Widening it
-- cannot refuse anything old code writes.
--
-- The list is 0680's (0549's plus `api_access`, INTEGRATION-API-PLAN D-API4) plus `roadrepair`: a CHECK is
-- replaced whole, so dropping `api_access` here would refuse every row the API-access switch writes.
--
-- Rollback: delete any `roadrepair` module rows, then restore 0680's list (0549's plus `api_access`).
alter table public.org_modules drop constraint if exists org_modules_key_check;
alter table public.org_modules add constraint org_modules_key_check check (module_key = any (array[
  'hazmatguard', 'training', 'messages', 'notifications', 'dispatch', 'navigation', 'chat_ai', 'api_access', 'roadrepair'
]));
