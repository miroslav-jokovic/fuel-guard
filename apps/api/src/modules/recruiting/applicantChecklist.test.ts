import { describe, it, expect } from "vitest";
import { driverPlacementIds, hiringChecklist, packetDriverMarkCount, withHow, APPLICATION_RELEASE_ORDER, type HiringChecklistInputs } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";
import { applicantChecklist, isChecklistError } from "./applicantChecklist.js";

/**
 * Gathering the evidence one applicant's checklist folds over (B3).
 *
 * Two properties carry this file, and neither can be checked anywhere else:
 *
 *   · **the endpoint's answer IS the fold's answer.** Every rule lives in `packages/shared`, so the
 *     only thing that can go wrong here is reading the wrong column — and the test that catches that
 *     is one that builds the same state twice, once as database rows and once as fold inputs, and
 *     demands they agree. An assertion that checked the states by hand would be a second copy of the
 *     rules, in the place this module exists not to have them.
 *   · **the tenant scope is explicit.** The API reads with the service role, which BYPASSES RLS, and
 *     seven reads is seven chances to leave an `org_id` off.
 */

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const INVITE = "11111111-2222-4333-8444-555555555555";

/**
 * ⚠ **`supabaseRecorder` does not apply filters, order or limit** — a flat fixture hands every row
 * back to every query, so a service that forgot `.eq("invitation_id", …)` or `.order(…)` would pass
 * a test written against one. Two of the properties below are precisely about narrowing (the live
 * invitation, and marks counted against it), so they are only real if the fake narrows.
 *
 * `postgrestFixture` is that fake, and it moved to `src/testing/` in B4 so the board's test and this
 * one cannot come to disagree about which one PostgREST is. Its header carries the two green
 * assertions that proved nothing before it existed.
 */
const table = postgrestFixture;

/**
 * What the endpoint answers for these inputs: the fold, plus how each finished step was done (AS-6, §4.5) —
 * both pure functions of the same inputs, so "the endpoint IS the fold" still holds, now for both halves.
 */
const fold = (inputs: HiringChecklistInputs) => withHow(hiringChecklist(inputs), inputs);

const own = (row: Record<string, unknown>) => ({ org_id: ORG, ...row });

const authRows = () =>
  APPLICATION_RELEASE_ORDER.map((purpose, i) => ({
    id: `auth-${i}`,
    purpose,
    accepted_at: "2026-09-01T00:00:00Z",
    revokes: null,
  }));

/**
 * ⚠ Each row at a real stop, in the queue's order (L-1): the count reads `placement_id` against the
 * CURRENT stops, so a row without one — or at a withdrawn line — is not a mark that counts.
 */
const markRows = (n: number, invitation = INVITE) =>
  driverPlacementIds(null).slice(0, n).map((placement_id, i) => ({
    id: `mark-${invitation}-${i}`, invitation_id: invitation, placement_id,
  }));

/**
 * ⚠ A fixed date, passed in, and not `new Date()` (Q-HM9). The §391.23(a)(2) window is measured from
 * the hire date or — for an applicant, which is every fixture here — from today, so a test that let
 * the service read the clock would be a test whose employment fixtures aged out of the window on a
 * date nobody chose. The seed's dates below are positioned against THIS day.
 */
const TODAY = "2026-09-18";

/**
 * Two DOT-regulated previous employers inside the three-year window, and one earlier job outside it.
 *
 * ⚠ The third row is the one that makes this fixture discriminate rather than merely pass. A seed
 * with only owed employers cannot tell a service that folds the window correctly from one that
 * counts every employment row it can see — which is exactly the "fixture too uniform to discriminate"
 * failure this file's own header names.
 */
const employmentRows = () => [
  { id: "emp-answered", driver_id: DRIVER, employer_name: "Kowlage Haulage",
    started_on: "2024-01-01", ended_on: "2025-06-30", dot_regulated: true },
  { id: "emp-open", driver_id: DRIVER, employer_name: "Rivergate Freight",
    started_on: "2025-07-01", ended_on: "2026-05-31", dot_regulated: true },
  // Outside the §391.23(a)(2) three-year window, so no inquiry is owed on it.
  { id: "emp-old", driver_id: DRIVER, employer_name: "Ninth Street Cartage",
    started_on: "2015-01-01", ended_on: "2016-01-01", dot_regulated: true },
];

/**
 * One letter sent, and answered. `emp-open` has had none, so one employer is still outstanding.
 *
 * ⚠ The second row is `drug_alcohol` AGAINST `emp-open`, and it is the whole reason this fixture
 * discriminates. §40.25 drug-and-alcohol inquiries apply to non-FMCSA DOT safety-sensitive
 * employment only — §391.23(e) routes FMCSA carriers to the Clearinghouse — so the service filters
 * them out, and `emp-open` must still read as nobody-has-written-to-them. **Without this row,
 * deleting the `kind` filter from the service changed no test's answer**: measured by mutation on
 * 2026-09-18, it came back green and proved nothing. With it, dropping the filter makes `emp-open`
 * look answered and the count goes wrong.
 */
const inquiryRows = () => [
  { driver_id: DRIVER, employment_id: "emp-answered", kind: "safety_performance",
    contacted_on: "2026-09-05", outcome: "responded" },
  { driver_id: DRIVER, employment_id: "emp-open", kind: "drug_alcohol",
    contacted_on: "2026-09-06", outcome: "responded" },
];

/**
 * One filed record, as production holds it: `occurred_on` is NOT NULL (G-3 reads it), and an MVR names
 * the state it came from — the seed's driver is licensed in Illinois on their own row, which since AW7
 * (C2b3) is a licence the MVR is owed for.
 */
const record = (kind: string, extra: Record<string, unknown> = {}) => ({
  driver_id: DRIVER, kind, occurred_on: "2026-09-04",
  ...(kind === "mvr" ? { detail: { source: "recorded_act", jurisdiction: "IL" } } : {}),
  ...(kind === "road_test" ? { detail: { source: "road_test" } } : {}),
  ...extra,
});

/** One applicant, mid-flow: approved, three screening records in, packet half-signed. */
const seed = (over: Record<string, Array<Record<string, unknown>>> = {}, rpc?: (fn: string, args: unknown) => unknown) => {
  const rows: Record<string, Array<Record<string, unknown>>> = {
    // §7's legacy rule: no Part 1 row, and the identity 0365's screen took is on the driver's row.
    drivers: [{ id: DRIVER, hire_date: null, date_of_birth: "1985-04-12", cdl_number: "D1234567", cdl_state: "IL" }],
    application_invitations: [
      {
        id: INVITE,
        driver_id: DRIVER,
        created_at: "2026-09-01T00:00:00Z",
        application_sent_at: "2026-09-01T12:00:00Z",
        review_requested_at: "2026-09-02T00:00:00Z",
        approved_at: "2026-09-03T00:00:00Z",
        signing_opened_at: "2026-09-08T00:00:00Z",
        submitted_at: null,
      },
    ],
    application_drafts: [{ invitation_id: INVITE }],
    driver_authorizations: authRows().map((r) => ({ ...r, driver_id: DRIVER })),
    qualification_records: [record("mvr"), record("drug_test"), record("psp_report")],
    psp_requests: [{ id: "psp-1", driver_id: DRIVER }],
    application_packet_marks: markRows(3),
    driver_employment_history: employmentRows(),
    employer_inquiries: inquiryRows(),
    ...over,
  };
  return createSupabaseRecorder({
    tables: Object.fromEntries(
      Object.entries(rows).map(([name, list]) => [name, table(list.map(own))]),
    ),
    ...(rpc ? { rpc } : {}),
  });
};

/** The same state, expressed as what the fold takes. Kept beside `seed` so the two stay in step. */
const asInputs = (over: Record<string, unknown> = {}) => ({
  invitedAt: "2026-09-01T00:00:00Z",
  intake: { v2: false, completedAt: null },
  identityOnFile: true,
  phases: {
    applicationSentAt: "2026-09-01T12:00:00Z",
    reviewRequestedAt: "2026-09-02T00:00:00Z",
    approvedAt: "2026-09-03T00:00:00Z",
    signingOpenedAt: "2026-09-08T00:00:00Z",
    submittedAt: null,
  },
  hasDraft: true,
  authorizations: authRows(),
  qualificationKinds: ["mvr", "drug_test", "psp_report"],
  // AW7: the legacy link's draft declares nothing, so the licence on the driver's row is the one owed;
  // G-3: thirty carrier days before the invitation (2026-09-01, 19:00 on 08-31 in Chicago).
  licenceJurisdictions: ["IL"],
  mvrs: [{ jurisdiction: "IL", occurredOn: "2026-09-04" }],
  mvrFreshSince: "2026-08-01",
  psp: { requested: true, reportReceived: true },
  packetMarks: 3,
  // ⚠ `outstanding: 1` is `emp-open` — the employer nobody has written to. `emp-answered` is closed
  // and `emp-old` is outside the window, so neither is owed. Q-HM9.
  investigation: { outstanding: 1, awaiting: 0 },
  hiredAt: null,
  ...over,
});

describe("the endpoint answers exactly what the fold answers", () => {
  /**
   * ⚠ **The assertion this file exists for** (B3's done-when, in as many words). It compares whole
   * objects rather than picking states out, so a column read wrongly shows up as a difference no
   * matter which step it belongs to — and no rule is restated here to be got wrong separately.
   */
  it("matches the fold for the same rows, step for step", async () => {
    const rec = seed();
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    expect(isChecklistError(result)).toBe(false);
    expect(result).toEqual(fold(asInputs()));
  });

  /**
   * AS-2 (D-AS1): an applicant added at the desk has a live invitation that records no parts — nothing was
   * sent, so "Invitation sent" must not read done. The same rows with the link sent read it done.
   */
  it("an applicant added with nothing sent is not invited; the same link once sent is", async () => {
    const row = { id: INVITE, driver_id: DRIVER, created_at: "2026-09-01T00:00:00Z", application_sent_at: null, review_requested_at: null, approved_at: null, signing_opened_at: null, submitted_at: null };
    const stateOf = async (requested_parts: string[] | null) => {
      const result = await applicantChecklist(seed({ application_invitations: [{ ...row, requested_parts }] }).client, ORG, DRIVER, TODAY);
      if (isChecklistError(result)) throw new Error(JSON.stringify(result));
      return result.steps.find((s) => s.key === "invitation_sent")?.state;
    };
    expect(await stateOf([])).not.toBe("done");
    expect(await stateOf(["documents"])).toBe("done");
    expect(await stateOf(null)).toBe("done");
  });

  /** And it must keep matching as the evidence changes, or the comparison above proves one case. */
  it("matches the fold for an applicant nobody has invited", async () => {
    const rec = seed({
      application_invitations: [],
      application_drafts: [],
      driver_authorizations: [],
      qualification_records: [],
      psp_requests: [],
      application_packet_marks: [],
    });
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    expect(result).toEqual(
      fold({
        invitedAt: null,
        // The identity on the driver's row is read, and must not finish a Part 1 nobody was sent.
        identityOnFile: true,
        phases: null,
        // AW7: the driver's row still says where they are licensed, invitation or not.
        licenceJurisdictions: ["IL"],
        mvrs: [],
        hasDraft: false,
        authorizations: [],
        qualificationKinds: [],
        psp: { requested: false, reportReceived: false },
        packetMarks: 0,
        hiredAt: null,
      }),
    );
  });

  it("matches the fold for a finished hire", async () => {
    const kinds = [
      "mvr", "clearinghouse_full", "drug_test", "medical_registry_verification",
      "road_test", "psp_report",
    ];
    const rec = seed({
      drivers: [{ id: DRIVER, hire_date: "2026-09-10", date_of_birth: "1985-04-12", cdl_number: "D1234567", cdl_state: "IL" }],
      // A road test as its ceremony files it: only on a pass, with its source (A-8).
      qualification_records: kinds.map((kind) => record(kind)),
      application_packet_marks: markRows(packetDriverMarkCount(null)),
    });
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    expect(result).toEqual(
      fold(asInputs({
        qualificationKinds: kinds,
        packetMarks: packetDriverMarkCount(null),
        hiredAt: "2026-09-10",
      })),
    );
  });
});

describe("names the office user beside 'In the office' (AS-6, §4.5)", () => {
  const OFFICE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const paperInvite = (by: string) => [{
    id: INVITE, driver_id: DRIVER, created_at: "2026-09-01T00:00:00Z", application_sent_at: null, review_requested_at: null,
    approved_at: null, signing_opened_at: null, submitted_at: null,
    paper_application_recorded_at: "2026-11-30T09:00:00Z", paper_application_recorded_by: by,
  }];

  it("looks the name up in this org's directory and never sends the user id on", async () => {
    const rec = seed({ application_invitations: paperInvite(OFFICE) }, (fn, args) =>
      fn === "org_member_directory" && (args as { p_org_id: string }).p_org_id === ORG
        ? [{ user_id: OFFICE, email: "dana@example.com", full_name: "Dana Office" }]
        : []);
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    if (isChecklistError(result)) throw new Error(JSON.stringify(result));
    expect(result.how.application_filled).toEqual({ via: "office", at: "2026-11-30T09:00:00Z", by: "Dana Office" });
    expect(JSON.stringify(result.how)).not.toContain(OFFICE);
    expectOrgScoped(rec, ORG);
  });

  it("still names somebody who has left the org, through memberLabels' per-person lookup", async () => {
    const rec = seed({ application_invitations: paperInvite(OFFICE) }, () => []);
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    if (isChecklistError(result)) throw new Error(JSON.stringify(result));
    // The recorder's auth fake answers `<id>@example.test`: a departed user is named, never left blank.
    expect(result.how.application_filled?.by).toBe(`${OFFICE}@example.test`);
  });
});

describe("what it reads, and from where", () => {
  /**
   * ⚠ The service role bypasses RLS, so every read has to carry its own org filter — and
   * `expectOrgScoped` checks the queries that were MADE, which is why the table set is asserted
   * beside it. A service that read six tables instead of nine would pass the scope check by doing
   * less, and the first assertion alone could not tell that apart from doing it right.
   */
  it("scopes every read to the org the caller is in", async () => {
    const rec = seed();
    await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    expectOrgScoped(rec, ORG);
    // ⚠ And that it read all nine, so a scope check over six queries cannot pass by reading less.
    // ⚠ The last two are Q-HM9's: the §391.23 investigation needs the declared employment history
    // AND the contact attempts, and reading only one of them would silently fold the wrong answer
    // rather than fail — an empty history reads as "nothing owed", which is the trap the fold's own
    // `historyDeclared` guard exists for.
    expect(new Set(rec.queries.map((q) => q.table))).toEqual(new Set([
      "drivers", "application_invitations", "driver_authorizations", "qualification_records",
      "psp_requests", "application_packet_marks", "application_drafts",
      "driver_employment_history", "employer_inquiries",
      // HANDBOOK-SIGNING-PLAN.md: whether the driver has finished the handbook's places.
      "handbook_marks",
      // §7 (C2b2): Part 1's row and a live trip, by the invitation. (`drivers` is read twice now — the
      // membership check and the legacy rule's identity — and is already in this set.)
      "application_intakes", "applicant_travel",
      // AW7 (C2b3): Part 1's licence list, and the carrier's zone G-3's thirty days are counted in.
      "application_intake_licences", "organizations",
      // §9 P12: the carrier's hire policy.
      "recruiting_settings",
      // HW8a (0539): the carrier's video list and this driver's ticks (the send is on the invitation).
      "orientation_videos", "orientation_video_attestations",
      // §10 CE2 (0545): the carrier's own step list (none here, so no record read).
      "hiring_carrier_steps",
    ]));
  });

  /**
   * ⚠ The 404 is a MEMBERSHIP check, not a lookup miss: the service role would read another org's
   * driver perfectly happily, and everything after this point believes the driver is ours.
   */
  it("refuses a driver who belongs to another org, and reads nothing else", async () => {
    const rec = seed({ drivers: [] });
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    expect(isChecklistError(result)).toBe(true);
    // One query: the membership check that failed. Nothing about this applicant was gathered.
    expect(rec.queries).toHaveLength(1);
  });

  /**
   * ⚠ The LIVE invitation is the newest one. A rehire has two — 0337 is explicit the applications
   * must not merge — and folding the older one would report last spring's progress as this week's.
   */
  it("folds the newest invitation when a driver has more than one", async () => {
    const rec = seed({
      application_invitations: [
        {
          id: "old-invite", driver_id: DRIVER, created_at: "2025-01-01T00:00:00Z",
          application_sent_at: "2026-09-01T12:00:00Z",
          review_requested_at: "2025-01-02T00:00:00Z", approved_at: "2025-01-03T00:00:00Z", signing_opened_at: null,
          submitted_at: "2025-01-04T00:00:00Z",
        },
        {
          id: INVITE, driver_id: DRIVER, created_at: "2026-09-01T00:00:00Z",
          application_sent_at: "2026-09-01T12:00:00Z",
          review_requested_at: null, approved_at: null, signing_opened_at: null, submitted_at: null,
        },
      ],
    });
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    expect(isChecklistError(result)).toBe(false);
    const steps = (result as { steps: Array<{ key: string; state: string }> }).steps;
    // The new link has not been sent to the office, so the application is NOT filled in — which the
    // old, certified invitation would have reported as done.
    expect(steps.find((s) => s.key === "application_filled")!.state).toBe("waiting_on_them");
  });

  /**
   * ⚠ **A REVOKED invitation is not the live one, and until B4 this read it as one.**
   * `applicationIntake`'s `resolveInvitation` treats a revoked row as a dead link and the pipeline
   * behind the board has always skipped them — so a recruiter who revoked a link and sent nothing
   * else saw the board fall back to the older application while this endpoint kept describing the
   * dead one. Two surfaces, one person, two answers: D-HM2's failure by name.
   */
  it("ignores a revoked invitation and folds the live one underneath it", async () => {
    const rec = seed({
      application_invitations: [
        {
          id: INVITE, driver_id: DRIVER, created_at: "2026-09-01T00:00:00Z",
          application_sent_at: "2026-09-01T12:00:00Z",
          review_requested_at: "2026-09-02T00:00:00Z", approved_at: "2026-09-03T00:00:00Z", signing_opened_at: "2026-09-08T00:00:00Z",
          submitted_at: null, revoked_at: null,
        },
        {
          id: "revoked-invite", driver_id: DRIVER, created_at: "2026-09-20T00:00:00Z",
          application_sent_at: "2026-09-01T12:00:00Z",
          review_requested_at: null, approved_at: null, signing_opened_at: null, submitted_at: null,
          revoked_at: "2026-09-21T00:00:00Z",
        },
      ],
    });
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    expect(isChecklistError(result)).toBe(false);
    const steps = (result as { steps: Array<{ key: string; state: string }> }).steps;
    // The revoked row is the NEWEST and has no stamps at all, so reading it would report an
    // application nobody had filled in and an office that had approved nothing.
    expect(steps.find((s) => s.key === "application_filled")!.state).toBe("done");
    expect(steps.find((s) => s.key === "office_approved")!.state).toBe("done");
  });

  /**
   * ⚠ Keyed on the INVITATION, never the driver. `application_packet_marks` is invitation-scoped for
   * 0339's reason — a rehire signs their own packet — and a driver-keyed count would add last year's
   * twenty-two to this year's none.
   */
  it("counts packet marks against the live invitation only", async () => {
    const rec = seed({
      application_packet_marks: [...markRows(2), ...markRows(packetDriverMarkCount(null), "old-invite")],
    });
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    expect(result).toEqual(fold(asInputs({ packetMarks: 2 })));
  });

  /**
   * ⚠ L-1: a mark at page 4 from before the withdrawal is still a row, and is not a mark that counts.
   * Twenty-one rows with p04 among them are twenty real stops — "Application signed" stays open.
   */
  /**
   * ⚠ Q-HM14: a company driver's walk has no p31b, so twenty marks sign their packet through — read
   * from the draft's answer. Without that read the step would sit open for ever, one stop short of
   * the paper's twenty-one.
   */
  it("counts the packet against the walk the draft's answer gives", async () => {
    const theirs = driverPlacementIds("company_driver").map((placement_id, i) => ({
      id: `mark-cd-${i}`, invitation_id: INVITE, placement_id,
    }));
    const signed = (applying_as: string | null) =>
      applicantChecklist(
        seed({
          // ⚠ The draft's REAL shape: the service's path select has to reach the key itself.
          application_drafts: [{ invitation_id: INVITE, payload: { date_of_birth: "1980-04-01", questionnaire: { applying_as } } }],
          application_packet_marks: theirs,
        }).client,
        ORG, DRIVER, TODAY,
      );
    const stateOf = async (applying_as: string | null) => {
      const r = await signed(applying_as);
      if (isChecklistError(r)) throw new Error(r.code);
      return r.steps.find((st) => st.key === "application_signed")!.state;
    };
    expect(await stateOf("company_driver")).toBe("done");
    expect(await stateOf("owner_operator")).not.toBe("done");
    expect(await stateOf(null)).not.toBe("done");
  });

  /**
   * ⚠ AF7: the declared licences come off the DRAFT by path, and each MVR's jurisdiction off its
   * `detail` by path — both in their real shapes, so the service's selects have to reach the keys.
   * A second state with no record keeps the step open and names it; recording it closes the step.
   */
  it("holds the MVR open until every licensing jurisdiction the draft declares has a record", async () => {
    const draft = {
      invitation_id: INVITE,
      payload: {
        date_of_birth: "1980-04-01",
        cdl_number: "D400-1234-5678",
        cdl_state: "IL",
        additional_licences: [{ issuing_authority: "Indiana BMV", number: "IN-99", expires_at: "2027-01-01" }],
      },
    };
    const mvr = (jurisdiction: string) => record("mvr", { detail: { source: "recorded_act", jurisdiction } });
    const mvrStep = async (records: Array<Record<string, unknown>>) => {
      const r = await applicantChecklist(
        seed({ application_drafts: [draft], qualification_records: records }).client,
        ORG, DRIVER, TODAY,
      );
      if (isChecklistError(r)) throw new Error(r.code);
      return r.steps.find((st) => st.key === "mvr")!;
    };

    const one = await mvrStep([mvr("IL")]);
    expect(one.state).toBe("waiting_on_us");
    expect(one.outstandingJurisdictions).toEqual(["Indiana BMV"]);
    // Only the authority leaves the draft — never a licence number.
    expect(JSON.stringify(one)).not.toContain("IN-99");

    const both = await mvrStep([mvr("IL"), mvr("indiana bmv")]);
    expect(both.state).toBe("done");

    // An MVR recorded with no jurisdiction (every one before AF7) covers no declared state.
    const unnamed = await mvrStep([record("mvr", { detail: { source: "recorded_act" } })]);
    expect(unnamed.outstandingJurisdictions).toEqual(["IL", "Indiana BMV"]);
  });

  it("does not count a mark on a line withdrawn from signing", async () => {
    const twenty = markRows(packetDriverMarkCount(null) - 1);
    const rec = seed({
      application_packet_marks: [...twenty, { id: "mark-p04", invitation_id: INVITE, placement_id: "p04" }],
    });
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    expect(result).toEqual(fold(asInputs({ packetMarks: packetDriverMarkCount(null) - 1 })));
  });

  /**
   * ⚠ D-HM6 and D-HUI5 together: a PSP bought on FMCSA's portal and filed by hand ticks this step
   * exactly as an ordered one does, because what the fold reads is the filed RECORD. A step that
   * only counted our own orders would nag an office that had already done the work.
   */
  it("counts a PSP filed from the portal, with no order behind it", async () => {
    const rec = seed({ psp_requests: [] });
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    const steps = (result as { steps: Array<{ key: string; state: string }> }).steps;
    expect(steps.find((s) => s.key === "psp")!.state).toBe("done");
  });

  /** An order with nothing back yet is the middle state — chase it, do not do it again. */
  it("shows an ordered PSP with no report as outstanding", async () => {
    const rec = seed({
      qualification_records: [record("mvr"), record("drug_test")],
    });
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    const steps = (result as { steps: Array<{ key: string; state: string }> }).steps;
    expect(steps.find((s) => s.key === "psp")!.state).toBe("waiting_on_them");
  });

  /**
   * ⚠ Whole authorization rows, because 0215 revokes by writing a NEW row rather than mutating one.
   * A read that selected `purpose` alone would report a revoked release as live.
   */
  it("honours a revoked release rather than counting the grant it cancelled", async () => {
    const rows = authRows().map((r) => ({ ...r, driver_id: DRIVER }));
    const rec = seed({
      driver_authorizations: [
        ...rows,
        {
          id: "revoke-1", driver_id: DRIVER, purpose: rows[0]!.purpose,
          accepted_at: "2026-09-05T00:00:00Z", revokes: rows[0]!.id,
        },
      ],
    });
    const result = await applicantChecklist(rec.client, ORG, DRIVER, TODAY);
    const steps = (result as { steps: Array<{ key: string; state: string }> }).steps;
    expect(steps.find((s) => s.key === "permissions_signed")!.state).toBe("waiting_on_them");
  });
});
