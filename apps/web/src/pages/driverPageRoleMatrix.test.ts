import { describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { sectionAccess, USER_ROLES, type AppSection, type UserRole } from "@silvicom/shared";
import { routeOpens } from "@/lib/routeOpens";
import DriverDetailPage from "@/pages/DriverDetailPage.vue";

/**
 * The driver page, role by role, against the SHIPPED matrix (DRIVER-PAGE-REDESIGN-PLAN §8.1, DP6).
 *
 * Every answer below comes from `sectionAccess` — the default each role ships with — and the page's
 * own gates, so a matrix change that alters what a role sees on this page fails here instead of on a
 * staging walk. What each role should see, from the plan and the API's own gates:
 *
 *   • page        — `routeOpens` on `/drivers/:id` (catalogue gate: roster view).
 *   • Edit driver — roster OR recruitment manage, the PATCH's `canWriteDriver`.
 *   • status      — roster manage (the PATCH refuses `status` to anybody else, drivers.ts).
 *   • pay         — roster manage (Q-DP4 (a)).
 *   • Fuel tab    — fuel view (migration 0416, audit 2026-10-03 finding 1).
 *   • Equipment   — maintenance view (the shop's assets route, DE2b).
 *   • Export      — roster manage (the binder request's own gate).
 */
const role = vi.hoisted(() => ({ value: "admin" as string }));
vi.mock("@/stores/session", async () => {
  const { sectionAccess: access } = await import("@silvicom/shared");
  return {
    useSessionStore: () => ({
      can: (s: string) => access(role.value as never, s as never) === "manage",
      canView: (s: string) => access(role.value as never, s as never) !== "none",
    }),
  };
});
vi.mock("@/components/notes/useUnitNotes", async () => (await import("@/components/notes/notesTesting")).notesOff());
vi.mock("@/components/notes/NotesDrawer.vue", async () => (await import("@/components/notes/notesTesting")).notesStub());
vi.mock("@/lib/supabase", () => ({ supabase: { from: () => ({ select: () => ({}) }) } }));
vi.mock("@/lib/api", () => ({
  apiDownload: vi.fn(),
  apiFetch: vi.fn(async (path: string) =>
    path.endsWith("/dispatch-hold")
      ? { ok: true, data: { held: false, cause: null, violationOn: null } }
      : { ok: true, data: { driver: { id: "d-1", full_name: "Dana Whitfield", status: "active" } } }),
}));
vi.mock("@/stores/toast", () => ({ useToastStore: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/composables/useDqExports", async () => {
  const { ref } = await import("vue");
  return { useRequestBinder: () => ({ mutateAsync: vi.fn(), isPending: ref(false) }) };
});

const STUBS = {
  QualificationSection: true, DriverAttentionCard: true, DriverFuelSection: true, SevenDayStatementSection: true,
  ChatAboutCard: true, HomeTimeButton: true,
  HolderEquipmentCard: { template: '<div data-testid="equipment" />' },
  DriverOverview: { name: "DriverOverview", props: ["driver", "canEdit", "canSeePay"], template: "<div />" },
  DriverEditDrawer: { name: "DriverEditDrawer", props: ["open", "driver", "lifecycle"], template: "<div />" },
};

async function mountAs(r: UserRole) {
  role.value = r;
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/drivers/:id", component: DriverDetailPage }] });
  await router.push("/drivers/d-1");
  await router.isReady();
  const w = mount(DriverDetailPage, { global: { plugins: [router, VueQueryPlugin], stubs: STUBS } });
  await flushPromises();
  return w;
}

const has = (r: UserRole, s: AppSection, level: "view" | "manage") =>
  level === "view" ? sectionAccess(r, s) !== "none" : sectionAccess(r, s) === "manage";

const opens = (r: UserRole) => routeOpens("/drivers/:id", {}, { role: r, admin: r === "admin" });

describe("the driver page, role by role (§8.1)", () => {
  it("opens for exactly the roles that hold roster view — technician, accountant and driver get no page", () => {
    expect(USER_ROLES.filter(opens).sort()).toEqual(
      ["admin", "auditor", "dispatcher", "fleet_manager", "recruiter", "safety_manager"].sort(),
    );
  });

  it.each(USER_ROLES.filter(opens))("shows %s only what its grants allow", async (r) => {
    const w = await mountAs(r);
    const tabs = w.findAll("[role=tab]").map((t) => t.text());
    const buttons = w.findAll("button").map((b) => b.text());

    expect(tabs).toEqual(["Overview", "File", ...(has(r, "fuel", "view") ? ["Fuel"] : [])]);
    expect(buttons.includes("Edit driver")).toBe(has(r, "roster", "manage") || has(r, "recruitment", "manage"));
    expect(w.find("[data-testid=equipment]").exists()).toBe(has(r, "maintenance", "view"));
    expect(buttons.some((b) => b.includes("Export the file"))).toBe(has(r, "roster", "manage"));

    const overview = w.findComponent({ name: "DriverOverview" });
    expect(overview.props("canSeePay")).toBe(has(r, "roster", "manage"));
    expect(w.findComponent({ name: "DriverEditDrawer" }).props("lifecycle")).toBe(has(r, "roster", "manage"));
  });

  it("matches the plan's named cases — the matrix is read, so this says what it reads today", async () => {
    // Dispatcher: no pay, no edit, fuel yes. Recruiter: edits, no status, no pay, no fuel, no equipment.
    expect([has("dispatcher", "fuel", "view"), has("dispatcher", "roster", "manage")]).toEqual([true, false]);
    expect([has("recruiter", "recruitment", "manage"), has("recruiter", "fuel", "view"), has("recruiter", "maintenance", "view")]).toEqual([true, false, false]);
  });
});
