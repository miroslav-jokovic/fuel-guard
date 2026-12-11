#!/usr/bin/env node
/**
 * Fitness function — architectural boundaries that must hold as the codebase grows.
 *
 *  1. Feature isolation (web + driver + api): a feature under `apps/<app>/src/features/<name>` — and,
 *     since the 2026-08-26 re-founding, an API module under `apps/api/src/modules/<name>` (D-ARC1,
 *     docs/ARCHITECTURE.md) — must not import a sibling's internals, via alias OR a relative path that
 *     climbs across. Shared code lives in `@/composables`, `@/components`, `@/lib`, `@/stores`.
 *  2. Hazmat packages stay dependency-free (D3 / G5): `@hazmat/engine`, `@hazmat/data` and
 *     `@hazmat/placards` may not import `@silvicom/*` or the web `@/` alias; engine↔data stay apart, and
 *     placards may lean on the engine only (it renders placards for engine verdicts).
 *  3. Engine determinism: `@hazmat/engine` (the pure decision engine) may not use non-deterministic APIs
 *     (Date.now, argless new Date, Math.random, performance.now) or do I/O (fetch, require, node builtins),
 *     so a verdict is a pure function of its inputs — reproducible and testable.
 *
 * Accepted cross-feature deps go in the per-app ALLOW sets with a reason; anything else fails.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, dirname, sep } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const violations = [];

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|vue)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Which feature (if any) an absolute path belongs to, relative to a features root. */
function featureOf(absPath, featuresDir) {
  const prefix = featuresDir + sep;
  if (!absPath.startsWith(prefix)) return null;
  return absPath.slice(prefix.length).split(sep)[0] || null;
}

/**
 * Check one app's feature dir: no feature may reach into a sibling feature. Catches BOTH the `@/features/`
 * alias form and relative paths resolved onto the filesystem, so a `../otherFeature/x` leak can't hide.
 * Missing dir (e.g. the driver app not yet on this branch) → skip silently; the check activates on arrival.
 */
function checkFeatureIsolation(featuresDir, allow, label) {
  let features;
  try {
    features = readdirSync(featuresDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return; // no features dir for this app — nothing to check yet
  }
  const known = new Set(features);
  for (const feat of features) {
    for (const file of walk(join(featuresDir, feat))) {
      const src = readFileSync(file, "utf8");
      // Static `from "…"` / `import "…"` AND dynamic `import("…")` — the dynamic form was a known bypass.
      for (const m of src.matchAll(/(?:from|import)\s+["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']/g)) {
        const spec = m[1] ?? m[2];
        let target = null;
        const alias = /^@\/features\/([a-z0-9-]+)(?:\/|$)/i.exec(spec);
        if (alias) target = alias[1];
        else if (spec.startsWith(".")) target = featureOf(resolve(dirname(file), spec), featuresDir);
        if (!target || !known.has(target) || target === feat) continue;
        if (allow.has(`${feat} -> ${target}`)) continue;
        const kind = label === "api" ? "modules" : "features";
        violations.push(`[${label}] ${relative(ROOT, file)}  ->  ${kind}/${target}/…  (cross-${kind === "modules" ? "module" : "feature"} import)`);
      }
    }
  }
}

// Empty since 2026-08-26: the one entry ("anomalies -> ai") outlived its feature — features/ai was
// dissolved and nothing imports it. An allow-list entry with no matching import is how the NEXT leak
// gets waved through, so a dead entry is treated as rot, not as slack.
const WEB_ALLOW = new Set([]);
// Kept empty, and the story is worth keeping: an earlier audit predicted `features/loads/useLoads.ts`
// would be flagged for reaching into `features/auth` + `features/home`. It never was — both hooks were
// PROMOTED to `apps/driver/src/session/`, which is the intended fix for every entry that tries to land
// here: promote the shared thing out of `features/`, don't allow-list the leak.
const DRIVER_ALLOW = new Set([]);
// apps/api modules (D-ARC1, docs/ARCHITECTURE.md): the carve-outs land under apps/api/src/modules/<name>,
// and module isolation is enforced from the FIRST module — the dir not existing yet skips silently, the
// same forward-arming as the driver check below.
const API_ALLOW = new Set([
  // Samsara's roster syncs defer to McLeod on identity fields when the org has declared McLeod
  // roster master (isTmsRosterMaster, via mcleod's index only). A real cross-collector rule,
  // recorded here so the day it changes, this entry says who depended on it.
  "samsara -> mcleod",
  // The idle syncs run on Samsara's vendor client and share its token-missing error class.
  "idle -> samsara",
  // The Samsara scheduler is the cadence clock: it paces the idle syncs on the vendor's rhythm.
  "samsara -> idle",
  // The spend report prints the fleet idle verdict next to the money it explains.
  "fuel-spend -> idle",
  // A fetched PSP report is filed into the DQ record through evidence's registerDocument —
  // the collector→core write, made through the owner's interface exactly as D-ARC3 asks.
  "psp -> evidence",
  // The roster sweep files the licence and medical card McLeod reports as CERTIFICATIONS, not only
  // as drivers.* columns — closing the dual-source defect ARCHITECTURE.md §3 calls the audit's
  // sharpest finding, at the exact seam this sync would otherwise have widened (R1, Q2 option (a)).
  // Narrow by construction: recordSyncedCredentials only, through evidence's index, and the owner
  // holds the write-only-on-change invariant because insert_certification supersedes uncondition-
  // ally and this sweep runs nightly against a table nothing may prune.
  "mcleod -> evidence",
  // The retirement sweep asks the telematics feed whether a truck McLeod says is gone was driving
  // this morning (F6, FLEET-CENSUS-AND-IDLE-TRUTH-PLAN.md). A retirement is a claim about the world
  // and a fresh GPS fix is the world contradicting it, so the guard cannot be built out of McLeod's
  // own data — it has to reach the other collector. Narrow by construction: readVehiclePositions
  // only, through samsara's index, because `vehicle_positions` is layer=raw and check-table-access
  // seals it to its owner. The reverse edge ("samsara -> mcleod") has been here since the roster
  // syncs learned to defer on identity; this is the same cross-collector rule read the other way.
  "mcleod -> samsara",
  // The FleetPal catalogue sweep writes the shop's parts through maintenance's own writer
  // (`syncFleetpalPart`, FLEETPAL-INTEGRATION-PLAN.md F12, D-FP2): parts ARE the catalogue the Parts
  // page, the scanner and the count read, so a `fleetpal_parts` mirror beside it would be a second
  // catalogue nobody could keep in step. Narrow by construction: one function, through maintenance's
  // index, and the writer decides what FleetPal may overwrite and what stays the shop's.
  "fleetpal -> maintenance",
  // The same guard's second signal, added after the first proved insufficient (F14). A gateway can be
  // swapped out while the truck keeps working — unit 732's was, and the sweep retired it on
  // 2026-09-14 while its card was still buying diesel — so the retirement guard asks fuel "has this
  // truck bought anything lately?" as well as asking telematics "has it moved?". Narrow by
  // construction: readRecentlyFuelledVehicleIds only, through fuel's index, returning ids and never
  // transactions, so the roster sweep cannot start having opinions about gallons.
  "mcleod -> fuel",
  // The dispatch mirror's projection (LOADS-MIRROR-PLAN.md LR4, D-LMR4): McLeod's raw rows become the
  // product's loads. The two halves cannot share a module — `mcleod_dispatch_*` is layer=raw and
  // check-table-access seals it to mcleod, while `loads` / `load_stops` / `load_events` belong to
  // loads (D-ARC3). So mcleod reads and projects, and writes through loads' interface. Narrow by
  // construction: applyMirroredLoads only, through loads' index — the collector→core write D-ARC3
  // asks for, the same shape as "psp -> evidence" above.
  "mcleod -> loads",
  // The truck's McLeod home fleet (DISPATCH-BOARD-PLAN.md DB1, 0450). `vehicles` belongs to roster
  // (D-ARC3), and the fleet code arrives on mcleod's roster sweep — so mcleod reads it and writes it
  // through roster's interface, the same collector→core shape as "mcleod -> loads" above. Narrow by
  // construction: recordVehicleFleetCodes only, through roster's index, which writes ONE column and
  // only on change; mcleod keeps its own `tms_fleets` seed.
  "mcleod -> roster",
  // McLeod's hire of somebody who applied through 360 (ROSTER-LIFECYCLE-PLAN D-RL5, 2026-11-06: "hiring
  // is not done from 360"). The sweep decides the McLeod driver IS the applicant; the hire itself is
  // recruiting's — the `hire_applicant` door 0386 leaves open, the §391.23 records, the ended links — so
  // it is made through recruiting's interface rather than restated in the collector. Narrow by
  // construction: recordHireFromTms only, through recruiting's index.
  "mcleod -> recruiting",
  // The dispatch board's scope (DISPATCH-BOARD-PLAN DB3/DB4). Whose fleet is whose lives in mcleod's
  // `tms_fleets` and `tms_dispatchers`, both layer=raw and sealed to mcleod, so the board asks mcleod
  // for the caller's scope instead of reading them. Narrow by construction: readDispatchLinks only.
  "livemap -> mcleod",
  // The links card's people picker and its membership check (DB2): who in THIS org a McLeod login may
  // be linked to is org's directory, not mcleod's. Narrow: listOfficeMembers and lookupMemberRole only.
  "mcleod -> org",
  // ── the §396.17 annual inspection's three reads-and-writes-through-owners (D-AVI10) ───────────
  // maintenance owns the report; it owns none of what a report has to be made of. All three edges
  // go through the owner's index, which is exactly the shape D-ARC3 asks for rather than a leak:
  //   · evidence — the rendered PDF is filed with `fileGeneratedDocument` and the expiry recorded
  //     as a `certifications` row with `insertCertification`. These are the first callers of the
  //     EQUIPMENT half of a store that has accepted a tractor or trailer subject since 0146/0127.
  //   · roster   — reads unit number and VIN for §396.21(a)(4), and projects the expiry onto
  //     `dot_annual_inspection_expires_at` WITH the identity claim that stops the McLeod sweep
  //     replacing it (D-AVI9; the collector skips rows it does not own).
  //   · org      — the carrier's name and address, which §396.21(a)(2) requires the report to carry
  //     and §396.17(c)(2) requires the decal to name (0282).
  "maintenance -> evidence",
  "maintenance -> roster",
  // The truck and trailer files (UNIT-FILES-PLAN UF2): evidence owns the papers and the judgement,
  // roster owns the units. The rollup reads unit number, status, ownership and McLeod's typed dates
  // through `listUnitFileFacts` in roster's index — the same door shape as the inspection's edge
  // above — rather than a direct `.from("vehicles")` that no gate happens to stop.
  "evidence -> roster",
  "maintenance -> org",
  // Open work orders shows why an approved order is not in FleetPal (D-RW66; MAIN's answer to lane W's Q5,
  // 2026-12-10): the `repair_work_orders` worker's newest run on each order and that run's timeline, through ops'
  // index (`readLatestRunsBySubject`, `readRunTimeline`). Read-only; ops imports nothing of maintenance's.
  "maintenance -> ops",
  // "Can wait — FleetPal issue" on Open work orders (REPAIR-WORKER-PLAN D-RW56): approvers keep one list (D-RW24), so
  // the road worker's proposed FleetPal issues are listed and approved there, through roadrepair's own reader and
  // 0753's door (`readProposedBreakdownIssues`, `approveBreakdownIssue`). roadrepair imports no other module.
  "maintenance -> roadrepair",
  // ── the live map's three reads-through-owners (LM6, D-LM11) ──────────────────────────────────
  // `livemap` owns NO table. Its whole job is to answer one question the four tables behind it
  // cannot answer separately — where is my fleet and what is it doing — and to answer it on the
  // server, because D-LM11 rules that shipping six table shapes and the scoping rule into a browser
  // bundle is the thing to avoid. All three edges go through the owner's index:
  //   · samsara — `vehicle_positions` is `layer=raw` and `check-table-access.mjs` SEALS it to its
  //     collector, so this edge is not a preference; a direct select fails the build.
  //   · roster  — `vehicles` and `drivers` are core, so this one COULD have been a direct select.
  //     It is not, deliberately: reaching past an owner because no gate happens to stop you is how
  //     `drivers` came to be written from 54 files (docs/ARCHITECTURE.md §3).
  //   · loads   — same, and it returns nothing until LM12 turns the TMS feed on.
  "livemap -> samsara",
  "livemap -> roster",
  "livemap -> loads",
  // A load's route on the map (TRUCK-CARD-ROUTE-PLAN TC3, 2026-10-09): HERE's truck route, its
  // cache and the fuel solver are `routing`'s, and the map draws what they answer. The edge runs
  // this way and not routing -> livemap, and the endpoint lives here rather than in routing, because
  // `routing -> samsara/index` would close a module cycle (`samsara -> routing` exists, below).
  "livemap -> routing",
  // What is due on each truck and trailer — the 6-month, the oil change, an open repair order — for the
  // dispatch board's Warnings (DISPATCH-BOARD-V2-PLAN D-DBV5, 2026-10-16). FleetPal's PM tables are
  // fleetpal's, and the verdict is the shared `pmWarning`; fleetpal imports nothing of livemap's.
  "livemap -> fleetpal",
  // The driver's half of the same column (DBV4, 2026-10-16). The medical card and the CDL are the
  // driver's §391.51 file as evidence computes it (`getComplianceOverview`, the roster's own cells,
  // D-DQ6) — never `drivers.*_expires_at`. The random test is medstop's `readDriversDueForRandomTest`,
  // a bare set of driver ids the board redacts per reader (Q-DBV3). medstop already reads the board's
  // rows (`medstop -> livemap`, below), so the two cross through each other's index only, like
  // evidence and medstop; every call is at request time, never at module load.
  "livemap -> evidence",
  "livemap -> medstop",
  // Home time's alerts (HOME-TIME-PLAN D-HT13, 2026-11-13): the quarter-hourly job composes the periods
  // (roster), the pickups (loads), the fleet's dispatcher (mcleod) and the carrier's clock (org) — the
  // board's own four owners — and hands the result to messaging's one sender (`sendAlerts`). It lives here
  // and not in roster because `loads -> roster` exists, so `roster -> loads` would close a cycle.
  // messaging imports nothing of livemap's.
  "livemap -> messaging",
  // The board's "today" (F21 carrier-day fix, 2026-11-11): the annual chip and the drivers' credential
  // warnings are judged on the carrier's calendar day, `orgToday`, which org owns because it reads
  // `organizations`. One function through org's index — the same arrow evidence, maintenance and
  // inspections draw for it — so the board and the Shop's disagreements list cannot cut different days.
  "livemap -> org",
  // Broker mail (BROKER-MAIL-READER-PLAN P2) asks org two questions through its index only: who may see
  // every dispatcher's mail (`holdsNamedPermission`, Q-BM9) and what each member is called
  // (`listOfficeMembers`), so the page and the admin's mailbox list name people the way the Users page does.
  "broker-mail -> org",
  // Broker mail's texts (P3) leave through messaging's one text road — `sendAlerts` and the drain with its door
  // hook — through its index only; messaging imports nothing of broker-mail's.
  "broker-mail -> messaging",
  // A reply draft (P4, D-BMR11) states the load's truck, trailer, next stop, ETA and miles exactly as the
  // Dispatch board shows them, so it asks livemap's `readLoadStatusFacts` — the board's own rows, never a
  // second composition — through livemap's index. livemap imports nothing of broker-mail's.
  "broker-mail -> livemap",
  // The warning desk's routes (WARNING-DESK-PLAN WD4). followups stores Samsara ids, never roster keys (0653 §1),
  // so drawing a line asks three owners through their index only:
  //   · samsara — the follow-up's warnings (`listSubjectWarnings`, the raw table is sealed to its collector), the
  //     alert configurations' names, and a safety event's video fetched per click (D-WD7);
  //   · roster  — the unit number, the driver to call and their phone (`readSamsaraSubjects`, D-WD15);
  //   · org     — who did each action, named the way the Users page names them (`listOfficeMembers`).
  //   · livemap — an Out of route warning drawn on our own map (`readOffRouteViewCached`,
  //     OUT-OF-ROUTE-MAP-ANALYSIS D-ORM1): livemap already composes the trail, the load and the HERE route
  //     the drawer needs, and owns no table, so the drawer asks it rather than a fourth copy of that join.
  // None of the four imports anything of followups'.
  "followups -> samsara",
  "followups -> roster",
  "followups -> org",
  "followups -> livemap",
  // The escalation ladder (OPERATIONS-ORCHESTRATOR-PLAN D-ORC22, ORC-C3) rings a rung through messaging's one
  // alert sender (`sendAlerts`, `readAlertAudience`), so its recipients are the routed, matrix-filtered answer
  // every catalogued alert gets; the desk lists a case's messages through `readCaseCommunications`. Both
  // through messaging's index; messaging imports nothing of followups'.
  "followups -> messaging",
  // A playbook's case (ORC-C3) is coloured from its run and climbs the owner's escalation minutes; both are
  // the engine's tables, read only through lane K's readers in ops' index (`readRunsForCases`,
  // `readRunTimeline`, `readPlaybookEscalation`, ORC-K4a; D-ARC3). ops imports nothing of followups'.
  "followups -> ops",
  // A `play:repair_bills` case's drawer lists every bill handed to it and opens each one's file (lane B audit B#3,
  // MAIN ruling 2026-12-10 Q1, migration 0770). The bills ledger is fleetpal's table, read only through
  // `readCaseBills` / `readCaseBillFile` in fleetpal's index. fleetpal imports nothing of followups'.
  "followups -> fleetpal",
  // The measure week's report (§8) asks one question per matched load — is its McLeod dispatcher the
  // mailbox's owner? — and `tms_dispatchers` is mcleod's RAW table, so the answer comes through
  // `readFleetDispatchers` in mcleod's index, the same door loads and medstop use. mcleod imports
  // nothing of broker-mail's.
  "broker-mail -> mcleod",
  // The driver's own account closure (P4.2) closes their login by calling the roster module's
  // `disableDriverLogin` through its index — the ban, the push-token revoke and the
  // `app_access_enabled` flag. A second ban path in driver-app would be two implementations of
  // "this login is closed" that GoTrue would let drift apart, which is exactly the duplicate the
  // no-workarounds rule names. The table (0330) stays driver-app's; only the auth act is borrowed.
  "driver-app -> roster",
  // A rejected EFS row still needs its decline driver resolved against the canonical record.
  "efs -> fuel",
  // The transactions API re-ingests through the collector's entrypoints, and decline resolution
  // reads the card mirror through efs's index — core asking the collector, never parsing vendor data.
  "fuel -> efs",
  // Price-day bucketing borrows the org timezone the idle pipeline already derives.
  "fuel -> idle",
  // The spend report resolves station names against the canonical station record.
  "fuel-spend -> fuel",
  // Fleet MPG's numerator is a MEASURED distance, and the only measured distance this system has is
  // Samsara's odometer readings — read through the collector's own `readFleetDistance`, never off its
  // staging table (D-SEP1, D-MPG1). The alternative was fuel-spend deriving miles from fuel a second
  // time, which is the 1.31%-low numerator the MPG plan exists to retire.
  "fuel-spend -> samsara",
  // 0324: the sweep stamps `organizations.last_fuel_sweep_at` so a redeploy re-checks instead of
  // re-running. `organizations` is org's table and had two writers; `lint:table-writers` refused a
  // third from outside, so the stamp goes through `markFuelSweepComplete` — the gate's own
  // instruction, and the same arrow `efs`, `fuel`, `roster` and `samsara` already draw for org's
  // job bookkeeping.
  "fuel-spend -> org",
  // C7b: the Findings inbox assigns findings across both case tables, and `anomalies` belongs to the
  // anomalies module — `lint:table-writers` refused the direct update, so the assignment goes through
  // `assignAnomalies`. The inbox keeps the per-kind PERMISSION question, which is its own; the module
  // keeps the write to its table.
  "fuel-spend -> anomalies",
  // The weekly digest PDF prints the fleet's MPG, and there is now exactly one place that computes
  // it (M4, D-MPG1). insights asks fuel-spend's `getFleetMpg` rather than aggregating the fills it
  // already holds — which is what four surfaces did, and is why the Dashboard and the Spend trend
  // disagreed by 10.7% for the same week. A figure in a PDF gets quoted back months later, so a
  // second implementation here would be the copy with the longest fuse of the four.
  "insights -> fuel-spend",
  // The idle rollup finishes by deriving the price days its dollars are priced with.
  "idle -> fuel",
  // Q9 (docs/plans/fuel/DATA-PRECISION-AUDIT-2026-09-20.md §7.2): the idle cost basis prices an
  // idled gallon off the posted board. It takes the median through posted-prices' own reader rather
  // than a `raw-access-waiver` on `fuel_prices`, because §7.2b ruled the identical case that way —
  // all 24 existing waivers are an owner acting on its own table, and a foreign shortcut would have
  // been a new kind. This edge IS that ruling: a new arrow instead of a new hole.
  "idle -> posted-prices",
  // The weekly Pilot bill rebuilt in the old columns checks each diesel line against Pilot's quote for that
  // store and day (PILOT-INVOICE-FORMAT-ANALYSIS-2026-11-24 §3). Same ruling as the edge above: it asks
  // through posted-prices' own reader (`readPilotQuotes`), never a waiver on `fuel_prices`.
  "fuel-spend -> posted-prices",
  // Scoring judges a fill against the truck Samsara actually saw — the tank reconciliation.
  "anomalies -> samsara",
  // GPS co-location pairing: the collector infers which tractor a trailer travels with, but the
  // trailers write goes through roster's recordInferredTrailerPairing — the owner holds the
  // never-overwrite-manual invariant, the collector holds the vendor fetch (P1.2, D-SEP1).
  "samsara -> roster",
  // The reports surface triggers the weekly digest through org's index and reads detection
  // health through anomalies' index — insights is a reader of owners' interfaces by charter
  // (P1.6); it owns no tables and writes none.
  "insights -> org",
  "insights -> anomalies",
  // ── who to tell, asked of the owner of `memberships` (2026-09-21) ────────────────────────────
  // "which members may manage <section>" was written out by hand in three modules before the fuel
  // sweep needed a fourth, and each copy paired a service-role read of org's table with a role list
  // that has to agree with the section matrix. That is the shape this repo's no-workarounds rule
  // names outright — a hand-written role list beside a derived matrix — so the question now goes to
  // `usersWhoManage` in org's index, the same arrow these modules already draw for its job ledger.
  "evidence -> org",
  "financial -> org",
  // The planner reads live truck state (fuel level, HOS, location) through the collector's
  // typed fetchers — routing's stop-selection math needs where the truck IS. The deeper
  // vendor/math split inside fuelPlanning is the routing module's named debt (P1.7).
  "routing -> samsara",
  // The fuel planner asks which trailer the truck's current load carries, to know whether it burns
  // reefer fuel (TRAILER-LINK-PLAN D-TL2, TL3): McLeod's load, not the truck's stale GPS trailer
  // pairing. One narrow reader (`readTruckLoadTrailer`); loads imports nothing from routing.
  "routing -> loads",
  // Recon resolves a fill's station coordinates through routing's geocoder — a support
  // service by charter; the pair is deliberately narrow (geocodeStation only).
  "samsara -> routing",
  // The projection reads financial staging through the collector's exported readers — never the
  // raw tables (D-SEP1); the dedup rules live in financial, the vendor shape stays in mcleod.
  "financial -> mcleod",
  // The CPM denominator is Samsara actual GPS miles by owner ruling (2026-08-27, D-FS7's basis
  // decision exercised): the harness reads monthly vehicle miles through samsara's exported
  // reader — never the raw jurisdiction table.
  "financial -> samsara",
  // D-FIN12: the FUEL tie-out reads EFS card lines BY PRODUCT through the collector's exported
  // reader (efsLineItems.ts) — the derived fill has already folded a fill's lines together.
  "financial -> efs",
  // The three P5 surfaces read the money store through financial's interface — the deny-all RLS
  // posture (D-SEP7) makes these routers THE read path; none of them owns a table.
  "accounting -> financial",
  "billing -> financial",
  "maintenance -> financial",
  // Detection leans on the canonical record's helpers: attribution, geocodes, card assignments,
  // decline-driver resolution — reads through fuel's index, verdict flags written back per D-ARC3's
  // pinned exception (the flags live ON the canonical row by design).
  "anomalies -> fuel",
  // Ingest finishing means scoring starts: the collectors invoke the harness entrypoints.
  "efs -> anomalies",
  "fuel -> anomalies",
  // Filed reports and inquiry answers land in the DQ record through evidence's interface —
  // the writes the evidence carve-out pinned, now flowing as drawn.
  "recruiting -> evidence",
  // The DQ alert sweep and the application-nudge sweep share one clock; evidence hosts it.
  "evidence -> recruiting",
  // Ordering a PSP report checks the applicant's screening readiness and DOB coverage first.
  "psp -> recruiting",
  // The recruitment surface mounts the PSP ordering/import routers — screening is part of hiring.
  "recruiting -> psp",
  // Nearly every module tells somebody something. notify() is the fabric — entitlement, mutes,
  // quiet hours, dedupe — and these five call it through messaging's index rather than each
  // growing a private notification path.
  "efs -> messaging",
  "evidence -> messaging",
  // D-FIN3: a stale McLeod financial sweep or a failed finance job becomes a finding the office
  // sees — the same notify() fabric, the dqAlertScheduler shape, through messaging's index.
  "financial -> messaging",
  // The fuel half of the same ruling (DATA-PRECISION-AUDIT queue item 3): a nightly `fuel_spend_days`
  // rebuild that throws, or a sweep marker that stops moving, becomes a finding the fuel manager
  // sees. It earned the edge the hard way — the rebuild failed every six hours for seven days in
  // 2026-09 with `console.error` as its only reader, and fleet MPG read 8.61 against a true 6.91
  // until somebody noticed by eye.
  "fuel-spend -> messaging",
  // The fleet-parity check (FUEL-SAVINGS FL2, D-FL2): after every roster read, a truck or trailer
  // list that disagrees with McLeod's is a finding the equipment managers see — "a disagreement is a
  // notification", in the plan's words. notify() through messaging's index, and the recipients from
  // org's `usersWhoManage("equipment")` (the edge below), exactly the fuel-spend shape above.
  "mcleod -> messaging",
  "mcleod -> org",
  "fuel -> messaging",
  "recruiting -> messaging",
  // DRIVER-APP-ENTERPRISE-PLAN S1.1 (2026-11-27): the office's Dispatch → Send puts a McLeod load in
  // the driver's app (0655), and the driver and McLeod co-driver are told "New load from dispatch" —
  // the `load_offered` category that already existed for exactly this. notify() and loginForDriver
  // through messaging's index, the hazmat shape; messaging imports nothing of loads'.
  "loads -> messaging",
  // · ads -> messaging — the 2026-11-03 audit (H2): a pause the platform keeps refusing, and a connection
  //   no pause can use, reach a person through notify() (`modules/ads/alerts/`), not only a failed
  //   `ads_actions` row nobody reads. messaging imports nothing of ads'.
  "ads -> messaging",
  // · insights -> messaging — Ask AI's 80% and 100% cap bells (F21 R2b, Q-AI1 "admin alert at 80%"):
  //   notify() through messaging's index, recipients from org's `usersWhoManage("admin")` (the
  //   insights -> org edge above). Without it, a carrier's assistant stops at the cap with nobody told.
  "insights -> messaging",
  // · insights -> financial — Ask AI's finance tools (F21 R6a): `finance_report` and
  //   `income_statement` are the Fleet report's own `getFleetReport` / `getIncomeStatement`, called
  //   through financial's index, so an answer equals the page by construction. A second aggregation
  //   of the ledger in insights would be the copy D-AI2 forbids. financial imports nothing of insights'.
  "insights -> financial",
  // · insights -> livemap — Ask AI's `fleet_now` (F21 R6b) is livemap's `assistantFleetNow` over the
  //   live map's own cached board, so "how many are moving" counts the states the map draws.
  //   livemap imports nothing of insights'.
  "insights -> livemap",
  // · insights -> evidence — Ask AI's `driver_file_expirations` (F21 R6b) is evidence's
  //   `assistantDriverFiles` over `getComplianceOverview`, the Drivers page's own file read.
  //   evidence imports nothing of insights'.
  "insights -> evidence",
  // · insights -> maintenance — Ask AI's `annual_inspections_due` (F21 R6b) is maintenance's
  //   `assistantAnnualDue` over `readAnnualDue`, the Shop worklist's own reader.
  //   maintenance imports nothing of insights'.
  "insights -> maintenance",
  // · insights -> recruiting — Ask AI's `recruiting_counts` (F21 R6b) is recruiting's
  //   `assistantRecruiting` over `readApplicantPipeline`, the Applicants board's own read.
  //   recruiting imports nothing of insights'.
  "insights -> recruiting",
  // · insights -> fleetpal — Ask AI's `maintenance_cost` (F21 R6b) is fleetpal's
  //   `assistantMaintenanceCost`: the truck page's own `readCoverage` then `readUnitCost`, refused by
  //   the route's own D-FP4 rule. fleetpal imports nothing of insights'.
  "insights -> fleetpal",
  // · insights -> efs — Ask AI's `card_holds` (F21 R6b) is efs's `assistantCardHolds` over
  //   `listEfsCards`, the Fuel cards page's own list read (mirror only, masked in one place).
  //   efs imports nothing of insights'.
  "insights -> efs",
  // · insights -> loads — Ask AI's `loads_by_truck` (F21 R6b) is loads' `assistantLoadsByTruck`, the
  //   Loads page's own `listLoads` with the page's delivery window, so "748 delivered 14" is the
  //   Delivered tab with truck 748 picked. loads imports nothing of insights'.
  "insights -> loads",
  // · insights -> ifta — Ask AI's `ifta_report` (F21 R6b) is ifta's `assistantIftaReport`: the IFTA
  //   ledger page's `readIftaPeriod` turned into figures by the page's own shared `ledgerPosition`.
  //   ifta imports nothing of insights'.
  "insights -> ifta",
  // · ads -> org — Settings › Ads control's spend card (E1c, Q-AD36, ruled 2026-11-05) says when the
  //   daily check against Meta last finished. That fact is a row in org's job ledger (`jobs`), so it
  //   is read through org's index (`lastDoneJobByKey` only), the same arrow "fuel-spend -> org" and
  //   "insights -> org" draw for org's job bookkeeping. Injecting the reader through `adsRouter`'s
  //   deps was refused: that seam exists for D-AD17 (ads must not read recruiting), and using it for
  //   org would be a workaround. org imports nothing of ads'.
  "ads -> org",
  "roster -> messaging",
  // Dispatch refuses a driver blocked on return-to-duty (§40.25(j)). `loads -> messaging` went with
  // Release in LR6 (LOADS-MIRROR-PLAN.md): it was the notification a released load sent its driver.
  "loads -> recruiting",
  // The Loads board names each load's McLeod dispatcher (LOADS-MIRROR-PLAN.md LR7). The roster of
  // dispatchers is `mcleod`'s raw `tms_dispatchers`, read through `readFleetDispatchers`, never directly.
  "loads -> mcleod",
  // A dispatch text reads its appointments on the carrier's clock (LOADS-MIRROR-PLAN.md LR-D2), and
  // the one reader of `organizations.operating_hours->>'tz'` is idle's — the same borrow as fuel's.
  "loads -> idle",
  // The attribution trail reads Samsara's driver↔vehicle segments, the roster's
  // `driver_vehicle_assignments`, through the roster's reader (DISPATCH-LOADS-COUNTS-PLAN D-DLC5).
  "loads -> roster",
  // What each load pays is withheld from a reader the carrier has not switched on (LOAD-RATES-PLAN
  // D-RATE7): the Loads list and one load ask `holdsNamedPermission` — org's per-request read of
  // `org_role_permissions` — before adding `charges`, the same gate roster's notes routes ask through the
  // same index. One function; org imports nothing of loads'.
  "loads -> org",
  // A red hazmat verdict tells the office through the same fabric as everyone else.
  "hazmat -> messaging",
  // The Samsara scheduler paces the score sync and week snapshots — the cadence clock again.
  "samsara -> performance",
  // A score alert reaches the driver through the fabric.
  "performance -> messaging",
  // Score sync runs on the vendor client and shares its token-missing error class.
  "performance -> samsara",
  // The me-surface is a BFF: it serves each domain through its interface — loads' driver verbs,
  // performance's score, messaging's threads — edges, not reimplementations. And an abandoned
  // duty session tells its driver through the fabric.
  "driver-app -> loads",
  "driver-app -> performance",
  "driver-app -> messaging",
  // DF-12 (S8b, D-DA8): the driver's own HOS clocks. `driver_hos_clocks` is raw and sealed to samsara, so the me-surface
  // reads it through samsara's `readDriverHosClock`, as the dispatch board reads it through `readHosClocks`.
  "driver-app -> samsara",
  // DF-13 (S8f): the driver's own idle hours ARE their row of the Idling page's Drivers tab, read through idle's
  // `readIdleDriverBoard` — the same figure, never a second computation for the app.
  "driver-app -> idle",
  // DF-19 (S8h): a driver's referral enters by recruiting's one lead door (`acceptDriverReferral`), never a second
  // insert into recruiting_leads.
  "driver-app -> recruiting",
  // S8a (Q-DA3 (a)): the driver's breakdown report opens the case through roadrepair's own doors, stamped driver_app.
  "driver-app -> roadrepair",
  // S8g (Q-DA4): a driver's med card or CDL photo uses the reader's own upload and intake (document-reading) and lands
  // in paper intake's review queue (evidence) — the same two doors the office's scans use, never a second store.
  "driver-app -> document-reading",
  "driver-app -> evidence",
  // The hazmat me-surface resolves the calling driver the same way the main one does.
  "hazmat -> driver-app",
  // Every scheduler leans on org's job bookkeeping (start/finish/heartbeat — the SKIP LOCKED
  // contract): the platform module is the one everything may depend on, and nothing in it
  // depends back except through the fabric below.
  "efs -> org",
  "fuel -> org",
  "roster -> org",
  "samsara -> org",
  // The daily digest reports compliance posture; a member change notifies through the fabric.
  "org -> evidence",
  "org -> messaging",
  // The `fuel_events.event_type` vocabulary, read from its owner instead of restated (2026-09-06).
  // `fuel` owns the table (ARCHITECTURE.md §3); `samsara` writes both members of the set through the
  // webhook's sensor-reliability gate, and `org`'s weekly digest and `insights`' Ask-Data count are
  // the two readers that mean "siphoning" and so must exclude the unbelieved one. Three string
  // literals would have been cheaper and would have been a copy with a delay fuse — the exact shape
  // CLAUDE.md's no-workarounds rule names, and the reason none of these three readers filtered the
  // column at all until the second event type existed.
  "samsara -> fuel",
  "org -> fuel",
  "insights -> fuel",
  // Queue item 5 step 3: the dashboard endpoint prices idled hours with the SAME basis the Idling
  // page and the fuel-spend report use, read through `idle`'s index (Q9). `movingSpend` is a fuel
  // figure that depends on the idle basis, so an endpoint without this edge could not produce it.
  // F21 R6b rides the same arrow: Ask AI's `idle_report` is idle's `assistantIdleReport`, the
  // Idling page's own verdict (`readFleetIdleVerdict`) per week or month.
  "insights -> idle",
  // · insights -> inspections — Ask 360's `query_data` dataset `inspections` (D-AIN13, 2026-12-01) is
  //   inspections' `readInspectionsDataset` over `readRoadsideInspections`, the Roadside inspections page's
  //   own list read, called through inspections' index, so a count equals the page's list by construction.
  //   inspections imports nothing of insights'.
  "insights -> inspections",
  // · insights -> followups, insights -> samsara — the operations briefing (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1,
  //   D-ORC25, D-AIN4): its follow-up figure is followups' `countOpenByCategory` (the desk's tab badges) and its
  //   data-feed figure is samsara's `readSamsaraFeedHealth` (what `/samsara/feed-pulse` serves), each through
  //   the owner's index so the email and the page cannot disagree. Neither imports anything of insights'.
  "insights -> followups",
  "insights -> samsara",
  // · insights -> roster — the operations briefing's tire list (ORC-R1 detail, 2026-12-04) names each truck,
  //   trailer and driver with roster's `readSamsaraSubjects`, the read the Follow-ups desk draws its lines with,
  //   so the email and the desk name the same people. roster imports nothing insights'.
  "insights -> roster",
  // · insights -> ops — the briefing email's weekly figures per AI worker (ORC-R5, D-ORC58) are ops' `readWorkerWeeks`,
  //   read through its index, the reader the Automations rows use too; ops imports no module. (The Operations page,
  //   this edge's first reader, left with ORC-W6.)
  "insights -> ops",
  // ── FleetPal's two edges (FLEETPAL-INTEGRATION-PLAN.md F5, D-FP1/D-FP2) ──────────────────────
  //   · fleetpal -> roster — the matcher needs the candidate set, and `vehicles`/`trailers` are
  //     roster's. It reads them through `listEquipmentIdentities`, which is the same door the
  //     §396.17 inspection already uses ("maintenance -> roster" above), and it asks for RETIRED
  //     equipment as well because a truck sold in June still owns the repairs it had in May.
  //     A direct `.from("vehicles")` would also have passed `lint:table-access` as a read, which is
  //     precisely why this edge is declared: reaching past an owner because no gate happens to stop
  //     you is how `drivers` came to be written from 54 files.
  //   · maintenance -> fleetpal — the reconciliation screen is reached through the MAINTENANCE
  //     section, so its router lives there and calls the collector's exported functions. Nothing in
  //     `maintenance` parses a FleetPal payload (D-ARC1); it lists rows the collector staged and
  //     asks it to re-resolve them.
  "fleetpal -> roster",
  "maintenance -> fleetpal",
  //   · fleetpal -> org — the poller asks the jobs ledger when this org last finished a sweep
  //     (`lastDoneJob`), which is the same arrow `efs`, `fuel`, `roster` and `samsara` already draw
  //     for the ledger's own bookkeeping. The ledger is what stops two sweeps overlapping on one
  //     carrier, and a scheduler that kept its own idea of "last run" in memory would forget it on
  //     every deploy (F8).
  "fleetpal -> org",
  //   · medstop -> org — the Med-Stop poller asks the jobs ledger when this org last finished a sweep,
  //     for `fleetpal -> org`'s reason (MEDSTOP-PLAN §6, MS1).
  "medstop -> org",
  // · medstop -> evidence — a verified negative pre-employment drug test files the hiring step's
  //   `drug_test` record through `insertQualificationRecord`, the same door `recruiting` files through
  //   (MEDSTOP-PLAN §6 F-4, MS2b). · medstop -> messaging — the DER's `drug_alcohol_result` alert,
  //   through `notify()` like every other office alert (F-5).
  "medstop -> evidence",
  "medstop -> messaging",
  // · inspections -> messaging, inspections -> org — the stale-FMCSA-record alert (IC1c,
  //   `feed/staleAlert.ts`): `notify()` like every other office alert, to `usersWhoManage("safety")`,
  //   the matrix's own answer for who acts on the safety section. Neither module imports inspections.
  "inspections -> messaging",
  "inspections -> org",
  // · recruiting -> org — the "ready to screen" notice (APPLICATION-FLOW-V2-PLAN Q-AW56,
  //   `readyToScreen.ts`): `notify()` to `usersWhoManage("recruitment")`, the matrix's own answer for
  //   who acts on the recruitment section. The nudge sweep asks the same question but is HANDED its
  //   recipients by evidence's scheduler, which already drew this arrow; the notice fires inside the
  //   applicant's own request, where there is no scheduler to hand them over. Org imports nothing
  //   from recruiting.
  "recruiting -> org",
  // · inspections -> samsara — IC5 (INSPECTION-CHALLENGE-PLAN D-IC12): who was driving at an inspection,
  //   asked of Samsara and frozen as received through the collector's own `makeSamsaraRawFetcher` and
  //   `loadSamsaraToken`. samsara imports nothing of inspections'.
  "inspections -> samsara",
  // · tolls -> samsara — TL8a (TOLLS-PER-TRUCK-PLAN D-TL14, D-TL21): where each toll plaza stands and
  //   which trucks were at it when a toll was printed, read through the collector's own GPS-history
  //   fetchers, asset listers and `loadSamsaraToken` (its public index). samsara imports nothing of tolls'.
  "tolls -> samsara",
  // · inspections -> evidence — IC2 (INSPECTION-CHALLENGE-PLAN D-IC12): an inspection's ticket, court
  //   result and officer's copy are filed through `registerDocument` and listed through `listDocuments`,
  //   the DQ file's own door to `documents` (0476 adds the subject). evidence imports nothing of inspections'.
  "inspections -> evidence",
  // · inspections -> document-reading — IC10 (INSPECTION-CHALLENGE-PLAN D-IC13): a filed officer's report
  //   is handed to the reader through `intakeStoredBytes`, read under the `roadside_inspection_report`
  //   profile (D-DR1: a profile, never a second pipeline). document-reading imports nothing of inspections';
  //   the read gate is wired at the composition root (queue/handlers/documentRead.ts).
  "inspections -> document-reading",
  // · recruiting -> document-reading — HIRING-WORKFLOW-AUDIT §14 OF6b: the MVR a recruiter drops on the
  //   driving-record drawer is handed to the reader through `intakeStoredBytes` under the `mvr_report`
  //   profile, and its finished read fetched with `readOfBytes` — inspections' IC10 shape exactly.
  //   document-reading imports nothing of recruiting's; the read gate is wired at the composition root.
  "recruiting -> document-reading",
  // · evidence -> document-reading — DRIVER-PAPER-INTAKE-PLAN PI3: a scanned stack's pieces are read under the
  //   `compliance_paper` profile and their finished reads fetched with `readOfBytes`, which paper intake turns
  //   into `file_intake_items` review rows — the IC10/OF6b shape. The pieces are QUEUED through
  //   `intakeStoredBytes` from the composition root (queue/handlers/paperIntakeSplit.ts), so this edge carries
  //   only the read-back. document-reading imports nothing of evidence's.
  "evidence -> document-reading",
  // · loads -> document-reading — LOAD-WIZARD-PLAN D-LW1 (W1): a BOL the driver scans at a stop is filed as a
  //   `driver_scan` source through `intakeDriverScan`, its pages assembled with `senderAssemblyFor`, and read
  //   under the `shipping_document` profile with `requestRead` — the IC10 shape, one pipeline (D-DR1).
  //   document-reading imports nothing of loads'; the read gate is wired at the composition root.
  "loads -> document-reading",
  // · hazmat -> loads — LOAD-WIZARD-PLAN Q-LW1 → D-LW15 (owner, 2026-12-03): placards proposed from a driver's BOL are
  //   approved by the dispatcher of that load and truck, and only loads knows who that is (`placardApproverFor`,
  //   read through mcleod's dispatcher links). loads imports nothing of hazmat's.
  "hazmat -> loads",
  // · hazmat -> document-reading — LOAD-WIZARD-PLAN D-LW16 (2026-12-03): the driver's placard check names the stop
  //   whose BOL it was read from, through the reader's own read → photos join (`driverScanOfRead`), so the four-side
  //   placard photo is asked for at that stop. document-reading imports nothing hazmat's.
  "hazmat -> document-reading",
  // · broker-mail -> document-reading — REPAIR-WORKER-PLAN RW-M2 (Q-RW14 (a)): a repair bill the mail gateway stored
  //   in `mail_attachment_inbox` is handed to the reader through `intakeStoredBytes` under the `repair_bill` profile
  //   (`billInboxMover.ts`) — the IC10 shape, one pipeline (D-DR1). document-reading imports nothing of broker-mail's.
  "broker-mail -> document-reading",
  // · fleetpal -> broker-mail — REPAIR-WORKER-PLAN RW-B3: the bills code (`fleetpal/bills/`) implements lane M's
  //   `OpenRepairBillRun` against its exported `BillArrival` type and schedules its exported `moveBillInbox` with that
  //   opener (`billIntakeScheduler.ts`). broker-mail imports nothing of fleetpal's: the opener is injected, so the
  //   arrow points one way.
  "fleetpal -> broker-mail",
  // · fleetpal -> document-reading — REPAIR-WORKER-PLAN D-RW35: `readBillBytes` reads a bill's stored file back from
  //   the reader's private bucket through its exported `DOCUMENT_BUCKET`, at the source row's own `storage_path`,
  //   for lane F's FleetPal invoice attachment. document-reading imports nothing of fleetpal's.
  "fleetpal -> document-reading",
  // · inspections -> fleetpal — IC11 (INSPECTION-CHALLENGE-PLAN D-IC14): the repair record proposes the
  //   FleetPal work orders on an inspected unit; FleetPal's tables are read through its index
  //   (`readWorkOrdersOnUnits`), as the dispatch board reads `readUnitMaintenance`.
  "inspections -> fleetpal",
  // · medstop -> samsara — "find a collection site near the truck" (UX3, MEDSTOP-PLAN §7A.4) reads the
  //   assigned truck's newest fix through `readVehiclePositions`, the collector's own read interface,
  //   never `.from("vehicle_positions")` (a raw table sealed to its collector). samsara imports nothing
  //   of medstop's.
  "medstop -> samsara",
  // · medstop -> livemap — the random-draw list names who dispatches each drawn driver (MEDSTOP-PLAN
  //   §7A.19) through `readDriverDispatch`, the dispatch board's own rows, so the DER and the board name
  //   one person. livemap imports nothing of medstop's.
  "medstop -> livemap",
  // · recruiting -> medstop — the dispatch door (`returnToDutyHold`) reads a Med-Stop positive or
  //   refusal through `medstopViolationOn`, never `.from("medstop_*")` (F-5). medstop imports nothing
  //   of recruiting's, so the arrow points one way.
  "recruiting -> medstop",
  // · recruiting -> roster — ads D1c (2026-11-03): a lead becomes an applicant through roster's one door for
  //   making a person's driver row (`createDriverRecord`, exported from roster's index), never a second
  //   `.from("drivers").insert` that would have to remember `identity_source: "manual"` and the audit row.
  //   roster imports nothing recruiting's, so the arrow points one way.
  "recruiting -> roster",
  // · evidence -> medstop — the fleet queue and the restricted DQ binder show a Med-Stop hold to the
  //   §382.401(a) readers (MEDSTOP-PLAN §7A.15), reading `medstopViolationsByDriver`, the dispatch
  //   door's own read made org-wide, never `.from("medstop_*")`. The reverse arrow (medstop -> evidence)
  //   files a drug-test record; the two cross through each other's index only, like evidence and
  //   recruiting above.
  "evidence -> medstop",
  //   · fleetpal -> mcleod — the coverage bound's DENOMINATOR and its accounts-payable side, both
  //     through McLeod's own exported readers (`readLedgerTotalsRange`, `readVoucherNumbersWindow`)
  //     and never a `.from("mcleod_*")`, which `lint:table-access` would refuse outright. The edge
  //     exists because D-FP4 makes the ratio part of the feature: FleetPal cannot print a dollar
  //     without saying what fraction of the ledger's maintenance family it saw, and only McLeod
  //     knows that family's total. No money travels the other way — D-FLEET2 makes the general
  //     ledger the entire financial input and this arrow is a READ (F9b).
  //   · fleetpal -> samsara — cost per mile needs miles, and IFTA jurisdiction mileage is samsara's
  //     raw layer. Read through `readVehicleMonthlyMiles`, the same door the CPM harness uses. It
  //     is a MAINTENANCE metric on a maintenance page and it does not enter the fleet report
  //     (D-FP3); the arrow is here so that the day the mileage source changes, one export records
  //     who depended on it.
  "fleetpal -> mcleod",
  "fleetpal -> samsara",
  // The IFTA ledger's drill-down (2026-10-05): one jurisdiction's quarter, truck by truck. The
  // period RPCs (0256) already fold the trucks together, so the per-truck sums come through
  // samsara's own `readJurisdictionVehicleMiles` — the collector's door onto its jurisdiction table,
  // the same kind of read the CPM harness and FleetPal take — never a `.from()` on the raw table.
  "ifta -> samsara",
  // …and its purchases half: the tractor fills bought in that jurisdiction, through fuel's own
  // `readJurisdictionFills`, on the ledger row's own predicate, so the trucks' gallons add up to it.
  // ARCHITECTURE §4 always had ifta reading "samsara staging + fuel"; this is the fuel arrow drawn.
  "ifta -> fuel",
  // The roster sweep hands McLeod's fuel-tax switch (`tractor.exclude_fueltax`) to ifta's
  // `recordFuelTaxExclusion`, which owns the dated periods in 0433. The collector delivers the fact;
  // ifta decides what a period is. Same shape as `mcleod -> evidence` for credentials.
  "mcleod -> ifta",
  // …and the other way, a READ: McLeod's hand-keyed fuel receipts (cash and drivers' own cards,
  // `fuel_tax_history.source = 'F'`) are fuel bought, so the IFTA ledger and its state page add them
  // to "gallons bought" (IP6). Through the collector's `readFuelTaxReceipts`, never a `.from()` on
  // `mcleod_fuel_tax_receipts`; ifta maps McLeod's unit to our truck and drops card duplicates.
  // Same shape as `fleetpal -> mcleod`: a reader of McLeod facts, with nothing written back.
  "ifta -> mcleod",
  // An opening's area is a point (`adAreaSchema`), and a recruiter types a yard or a town: recruiting's
  // `GET /recruitment/place-suggest` (Q-AD44 (a), 2026-11-06) asks routing's `geocodeSuggest`, through
  // routing's index, under recruiting's own `recruitment: view` gate. Narrow by construction: that one
  // function, so there is one HERE client and one key; recruiting plans no routes and reads no route tables.
  "recruiting -> routing",
]);
checkFeatureIsolation(join(ROOT, "apps/web/src/features"), WEB_ALLOW, "web");
checkFeatureIsolation(join(ROOT, "apps/driver/src/features"), DRIVER_ALLOW, "driver");
checkFeatureIsolation(join(ROOT, "apps/api/src/modules"), API_ALLOW, "api");

// ── real-data guarantee (hardening plan Phase 2): sample/placeholder data may ONLY be imported by
// the dev-only component gallery. Production surfaces render live API data or nothing — a sample
// import anywhere else is how fake fuel stops end up demoed to a customer as if they were real. ──
const SAMPLE_IMPORT = /(?:from|import)\s+["'][^"']*\/(sample[A-Z][A-Za-z]*|sample-[a-z-]+)["']/g;
const SAMPLE_ALLOWED = new Set(["apps/driver/app/gallery.tsx"]);
let driverAppFiles = [];
for (const rel of ["apps/driver/app", "apps/driver/src"]) {
  try { driverAppFiles.push(...walk(join(ROOT, rel))); } catch { /* app not on this branch */ }
}
for (const file of driverAppFiles) {
  const relPath = relative(ROOT, file);
  if (SAMPLE_ALLOWED.has(relPath) || /sample[A-Z][A-Za-z]*\.(ts|tsx)$/.test(file)) continue;
  for (const m of readFileSync(file, "utf8").matchAll(SAMPLE_IMPORT)) {
    violations.push(`${relPath}  imports ${m[1]}  (sample data is gallery-only — real-data guarantee)`);
  }
}

// ── package boundary: the pure packages stay dependency-free of the app and of each other.
// @hazmat/* by D3/G5; `@hazmat/placards` was unscanned until 2026-08-26 — the exact blind spot this
// scan exists to prevent. It may import @hazmat/engine (it renders placards for engine verdicts,
// declared as a real dependency), but the app boundary holds for it like its siblings.
// @silvicom/qr joined 2026-09-08 (D-INV16): it encodes QR symbols and computes label geometry for
// both the API's PDF and the web preview, so anything it reached into would be pulled into a
// browser bundle and into pdfkit at once. ──
const PURE_PACKAGES = [
  ["packages/hazmat-engine", ["@silvicom/", "@/", "@hazmat/data"], "hazmat packages must stay dependency-free — D3/G5"],
  ["packages/hazmat-data", ["@silvicom/", "@/", "@hazmat/engine"], "hazmat packages must stay dependency-free — D3/G5"],
  ["packages/hazmat-placards", ["@silvicom/", "@/", "@hazmat/data"], "hazmat packages must stay dependency-free — D3/G5"],
  ["packages/qr", ["@silvicom/", "@/", "@hazmat/"], "@silvicom/qr must stay dependency-free of the workspace — D-INV16"],
  // The SMS calculator (INSPECTION-CHALLENGE-PLAN IC3, D-IC6/D-IC9): its numbers are compared with FMCSA's to the
  // point, so nothing app-side may leak into it.
  ["packages/sms-engine", ["@silvicom/", "@/", "@hazmat/"], "@silvicom/sms-engine must stay dependency-free of the workspace — D-IC9"],
];

/** Pure so the self-test can plant a synthetic file without touching the tree. */
function packageImportViolations(relPath, src, forbiddenSpecs, why) {
  const forbidden = new RegExp(`from\\s+["'](${forbiddenSpecs.map((s) => s.replace("/", "\\/")).join("|")})`, "g");
  return [...src.matchAll(forbidden)].map((m) => `${relPath}  ->  ${m[1]}…  (${why})`);
}

for (const [rel, forbiddenSpecs, why] of PURE_PACKAGES) {
  let pkgFiles;
  try { pkgFiles = walk(join(ROOT, rel)); } catch { continue; }
  for (const file of pkgFiles) {
    violations.push(
      ...packageImportViolations(relative(ROOT, file), readFileSync(file, "utf8"), forbiddenSpecs, why),
    );
  }
}

// ── the mail gateway (BROKER-MAIL-READER-PLAN D-BMR2): a closed list of imports, and no importers. ──
// apps/mail-gateway holds a token that opens every dispatcher mailbox in its Exchange scope, so what it
// may load is an ALLOWLIST, not a deny-list: its own files, @silvicom/shared (the contract), the
// database and AWS clients it runs on, zod and node builtins. No @supabase client (its database door is
// six functions over `postgres`, never the service role), no Express, nothing from another app. And no
// file anywhere else may import it — the API reaches the gateway only through the database.
const MAIL_GATEWAY_ALLOWED = [/^\.\/(?!.*\.\.\/)/, /^\.\.\/(?!\.\.\/)(?!.*\/\.\.\/)/, /^@silvicom\/shared$/, /^postgres$/, /^@aws-sdk\/client-(sts|ssm)$/, /^zod$/, /^vitest$/, /^node:[a-z_/]+$/];

/** Pure so the self-test can plant source. `file` is repo-relative. */
function mailGatewayViolations(file, src) {
  const out = [];
  const specs = [...src.matchAll(/(?:from|import)\s+["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']/g)].map((m) => m[1] ?? m[2]);
  // The allowlist covers what is BUNDLED into the Lambda — `src/`. A build script beside it
  // (build.mjs, which loads esbuild) runs on the CI machine and never ships.
  if (file.startsWith("apps/mail-gateway/src/")) {
    for (const spec of specs) {
      if (!MAIL_GATEWAY_ALLOWED.some((re) => re.test(spec))) out.push(`${file}  imports ${spec}  (the mail gateway imports only its allowlist — D-BMR2)`);
    }
  } else if (!file.startsWith("apps/mail-gateway/")) {
    for (const spec of specs) {
      if (/^@silvicom\/mail-gateway(\/|$)/.test(spec) || /(^|\/)apps\/mail-gateway\//.test(spec) || /(^|\/)mail-gateway\/src\//.test(spec)) {
        out.push(`${file}  imports ${spec}  (nothing may import the mail gateway — D-BMR2)`);
      }
    }
  }
  return out;
}

// Its own walk: `walk()` above descends into node_modules, which is fine for one feature folder and
// not for the whole of apps/ and packages/. Source only — build output and installed packages skipped.
function sourceFiles(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (["node_modules", "dist", "build", ".expo", "android", "ios", "coverage"].includes(e.name) || e.name.startsWith(".")) continue;
      sourceFiles(join(dir, e.name), out);
    } else if (/\.(ts|tsx|vue|mjs|js)$/.test(e.name)) out.push(join(dir, e.name));
  }
  return out;
}
for (const base of ["apps", "packages"]) {
  for (const file of sourceFiles(join(ROOT, base))) {
    violations.push(...mailGatewayViolations(relative(ROOT, file), readFileSync(file, "utf8")));
  }
}

// ── determinism: output must be a pure function of input (audit: engine-determinism). ──
// Two packages are in scope, and they are in scope for the same reason rather than by coincidence:
// each has TWO callers that must agree to the byte. @hazmat/engine's verdict is rendered on screen
// and stamped into a PDF; @silvicom/qr's matrix is drawn into a label PDF by the API and previewed
// as SVG in the browser, and I10's done-when is a pixel comparison between those two. A clock or a
// random source anywhere in either makes that comparison meaningless.
//
// @hazmat/data is deliberately NOT in scope — it legitimately does I/O, because loading the dataset
// is what it is for. Tests are exempt everywhere; a test may use a clock.
//
// This was a single hardcoded scan of packages/hazmat-engine/src until 2026-09-08. It became a loop
// when @silvicom/qr needed the same guarantee (INVENTORY-PLAN I1b) — adding a third package is one
// line here, which is the point of the shape.
const DETERMINISM_RULES = [
  [/\bDate\.now\s*\(/, "Date.now()"],
  [/\bnew\s+Date\s*\(\s*\)/, "new Date() (argless — use an injected clock)"],
  [/\bMath\.random\s*\(/, "Math.random()"],
  [/\bperformance\.now\s*\(/, "performance.now()"],
  [/\bfetch\s*\(/, "fetch() (I/O)"],
  [/\brequire\s*\(/, "require() (I/O)"],
  [/\bimport\s*\(/, "dynamic import() (I/O)"],
  // ⚠ The `node:[a-z_]+` alternative is not tidying. As written until 2026-09-08 this alternation
  // was `(?:node:|fs|os|…)` anchored to a closing quote, so it matched a bare `from "fs"` and NEVER
  // matched `from "node:fs"` — the prefixed spelling this repo itself uses at the top of this very
  // file, and the one anything written since Node 16 reaches for first. The rule was blind to the
  // form it was most likely to meet. Found by the self-test added at INVENTORY-PLAN I1b, which is
  // the argument for self-tests: a detector that matches nothing reads exactly like a clean tree.
  [/from\s+["'](?:node:[a-z_]+(?:\/[a-z_]+)?|fs|os|crypto|child_process|http|https|net|dns|dgram)["']/, "node builtin import (I/O)"],
  [/from\s+["']@supabase\//, "@supabase client import (I/O — the engine must not touch the DB)"],
];
const DETERMINISTIC_PACKAGES = [
  ["packages/hazmat-engine/src", "@hazmat/engine"],
  ["packages/qr/src", "@silvicom/qr"],
  ["packages/sms-engine/src", "@silvicom/sms-engine"], // D-IC9: the measurement date is an argument, never a clock
];

/** Pure so the self-test can plant synthetic source without writing a file into the tree. */
function determinismViolations(relPath, src, pkgName) {
  return DETERMINISM_RULES.flatMap(([re, what]) =>
    re.test(src) ? [`${relPath}  uses ${what}  (${pkgName} must stay deterministic/pure)`] : [],
  );
}

for (const [root, pkgName] of DETERMINISTIC_PACKAGES) {
  let pkgFiles;
  try { pkgFiles = walk(join(ROOT, root)); } catch { pkgFiles = []; }
  for (const file of pkgFiles) {
    if (/\.test\.tsx?$/.test(file)) continue; // tests may use clocks/random
    violations.push(...determinismViolations(relative(ROOT, file), readFileSync(file, "utf8"), pkgName));
  }
}

// ── self-test: prove the two package detectors actually fire, rather than trusting a green run. ──
// A scan that silently matches nothing looks exactly like a clean tree, which is how `lint:wsdl`
// crashed on a stale path for ten days without anybody being able to notice. There was no self-test
// on this script before 2026-09-08; INVENTORY-PLAN I1b asked to extend one and found none to extend.
if (process.argv.includes("--self-test")) {
  const fails = [];

  const planted = determinismViolations(
    "packages/qr/src/planted.ts",
    "export const pick = () => Math.random();",
    "@silvicom/qr",
  );
  if (!planted.some((v) => v.includes("Math.random()"))) {
    fails.push("determinism detector did not fire on a planted Math.random() in packages/qr");
  }
  if (determinismViolations("packages/qr/src/clean.ts", "export const two = 1 + 1;", "@silvicom/qr").length) {
    fails.push("determinism detector fired on clean source");
  }
  // Every rule gets a sample it must catch. A rule that silently stopped matching — a regex edited
  // without its test, a renamed API — would otherwise look exactly like a package that had gone
  // clean, which is the failure mode this whole self-test exists for.
  const RULE_SAMPLES = [
    "const t = Date.now();",
    "const d = new Date();",
    "const r = Math.random();",
    "const p = performance.now();",
    "await fetch(url);",
    "const m = require('fs');",
    "const m = await import('./x.js');",
    'import { readFileSync } from "node:fs";',
    'import { createClient } from "@supabase/supabase-js";',
  ];
  for (const sample of RULE_SAMPLES) {
    if (!determinismViolations("packages/qr/src/planted.ts", sample, "@silvicom/qr").length) {
      fails.push(`no determinism rule fires on: ${sample}`);
    }
  }
  if (RULE_SAMPLES.length !== DETERMINISM_RULES.length) {
    fails.push(
      `${DETERMINISM_RULES.length} determinism rule(s) but ${RULE_SAMPLES.length} sample(s) — every rule needs one`,
    );
  }

  const plantedImport = packageImportViolations(
    "packages/qr/src/planted.ts",
    'import { x } from "@silvicom/shared";',
    ["@silvicom/", "@/", "@hazmat/"],
    "self-test",
  );
  if (!plantedImport.length) {
    fails.push("package-boundary detector did not fire on a planted @silvicom import in packages/qr");
  }
  if (packageImportViolations("packages/qr/src/clean.ts", 'import { encode } from "uqr";', ["@silvicom/", "@/", "@hazmat/"], "self-test").length) {
    fails.push("package-boundary detector fired on a legitimate third-party import");
  }

  // The mail gateway's two directions (D-BMR2).
  if (!mailGatewayViolations("apps/mail-gateway/src/x.ts", 'import { createClient } from "@supabase/supabase-js";').length) {
    fails.push("mail-gateway allowlist did not fire on a planted @supabase import");
  }
  if (!mailGatewayViolations("apps/mail-gateway/src/x.ts", 'import { complete } from "../../api/src/lib/anthropic.js";').length) {
    fails.push("mail-gateway allowlist did not fire on a relative climb into another app");
  }
  if (!mailGatewayViolations("apps/mail-gateway/src/x.ts", 'import { build } from "esbuild";').length) {
    fails.push("mail-gateway allowlist did not fire on a build tool imported from src/");
  }
  if (mailGatewayViolations("apps/mail-gateway/build.mjs", 'import { build } from "esbuild";').length) {
    fails.push("mail-gateway allowlist fired on the build script, which is never bundled");
  }
  if (mailGatewayViolations("apps/mail-gateway/src/x.ts", 'import { z } from "zod";\nimport postgres from "postgres";\nimport { a } from "./a.js";').length) {
    fails.push("mail-gateway allowlist fired on allowed imports");
  }
  if (!mailGatewayViolations("apps/api/src/modules/broker-mail/x.ts", 'import { runCycle } from "@silvicom/mail-gateway";').length) {
    fails.push("mail-gateway importer rule did not fire on a planted import from apps/api");
  }

  if (violations.length) {
    fails.push(`real tree should be clean for the self-test baseline (${violations.length} violation(s))`);
  }
  if (fails.length) {
    for (const f of fails) console.error(`✗ self-test: ${f}`);
    process.exit(1);
  }
  console.log("✓ boundaries self-test — determinism and package-import detectors both fire on planted source, and not on clean source.");
  process.exit(0);
}

if (violations.length) {
  console.error(`✗ ${violations.length} boundary violation(s):`);
  for (const v of violations) console.error("  " + v);
  process.exit(1);
}
console.log("✓ boundaries ok — feature isolation (web + driver + api modules), pure packages dependency-free, @hazmat/engine and @silvicom/qr deterministic.");
