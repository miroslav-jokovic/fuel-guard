import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { TOKEN_SCOPE_SECTIONS, type OrgMember, type TokenRequestView } from "@silvicom/shared";

/**
 * Creating and approving a token (INTEGRATION-API-PLAN D-API16, D-API18, D-API19, D-API20): what the admin
 * relies on — the grid is the role's reach and only unticks; a partner starts without Settings; what is
 * sent is exactly what was ticked; the password prompt re-runs the same create; the token is shown once.
 */
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ apiFetch }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/stores/toast", () => ({ useToastStore: () => toast }));
vi.mock("@/components/StepUpPrompt.vue", () => ({
  default: {
    props: ["reason"],
    emits: ["confirmed", "cancel"],
    template: `<div data-testid="step-up">{{ reason }}<button data-testid="confirm" @click="$emit('confirmed')">Confirm</button></div>`,
  },
}));

const all = (a: string) => Object.fromEntries(TOKEN_SCOPE_SECTIONS.map((s) => [s, a]));
const REACH: Record<string, Record<string, string>> = {
  admin: all("manage"),
  auditor: all("view"),
  dispatcher: { ...all("none"), dispatch: "manage", fuel: "view" },
};
// A placeholder, not a credential: built at run time and all one letter, so the secret scan has nothing to read.
const TOKEN = `s360_test_${"x".repeat(40)}`;

let stepUpOwed = false;
let sent: Array<{ path: string; body: Record<string, any> }> = []; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => {
  stepUpOwed = false;
  sent = [];
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (path: string, opts?: { method?: string; body?: Record<string, unknown> }) => {
    const role = /role=(\w+)/.exec(path)?.[1];
    if (path.startsWith("/api/api-keys/access")) return { ok: true, status: 200, data: { role, access: REACH[role!] } };
    if (opts?.method === "POST") {
      if (stepUpOwed) {
        stepUpOwed = false;
        return { ok: false, status: 403, error: { code: "step_up_required", message: "Confirm your password to create a token." } };
      }
      sent.push({ path, body: opts.body as Record<string, any> }); // eslint-disable-line @typescript-eslint/no-explicit-any
      return { ok: true, status: 201, data: { token: TOKEN, key: { name: (opts.body as any).settings.name } } }; // eslint-disable-line @typescript-eslint/no-explicit-any
    }
    return { ok: true, status: 200, data: { tokens: [], requests: [] } };
  });
});

const mounted: VueWrapper[] = [];
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

async function open(request: TokenRequestView | null = null, members: OrgMember[] = []) {
  const { default: CreateTokenDrawer } = await import("./CreateTokenDrawer.vue");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const w = mount(CreateTokenDrawer, {
    props: { open: true, members, request },
    attachTo: document.body,
    global: { plugins: [[VueQueryPlugin, { queryClient: client }]] },
  });
  mounted.push(w);
  await flushPromises();
  return w;
}

const $ = <T extends Element>(sel: string) => document.body.querySelector<T>(sel);
const box = (name: string) => $<HTMLInputElement>(`input[aria-label="${name}"]`)!;
const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
async function type(label: string, value: string) {
  const field = [...document.body.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(label));
  const input = document.getElementById(field!.getAttribute("for")!) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event("input"));
  await flushPromises();
}
async function toggle(el: HTMLInputElement) {
  el.click();
  await flushPromises();
}
async function submit() {
  $<HTMLFormElement>("#create-token")!.dispatchEvent(new Event("submit"));
  await flushPromises();
}

describe("creating a partner token", () => {
  it("starts at Full access with Settings unticked, and sends exactly that", async () => {
    await open();
    expect(box("Write Dispatch").checked).toBe(true);
    expect(box("Read Settings").checked).toBe(false);
    expect(box("Read Admin")).toBeNull();
    await type("Token name", "Acme TMS");
    await type("Company or system", "Acme Logistics");
    await submit();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe("/api/api-keys");
    expect(sent[0]!.body.for).toEqual({ kind: "system", partnerName: "Acme Logistics", role: "admin" });
    expect(sent[0]!.body.settings.ceiling).toEqual({ settings: "none" });
  });

  it("unticking turns the preset into Custom over the same role, and sends the lowered section", async () => {
    await open();
    await toggle(box("Write Fuel"));
    expect(($<HTMLInputElement>('input[type="radio"][value="custom"]') ?? { checked: false }).checked).toBe(true);
    await type("Token name", "Acme TMS");
    await type("Company or system", "Acme Logistics");
    await submit();
    expect(sent[0]!.body.for.role).toBe("admin");
    expect(sent[0]!.body.settings.ceiling).toEqual({ settings: "none", fuel: "view" });
  });

  it("a box above the role is disabled and says why", async () => {
    await open({
      id: "00000000-0000-4000-8000-0000000000f1", requestedBy: null, requestedByName: "Dana", integrationName: "Acme", forCompany: "Acme",
      purpose: "Sync loads to Acme's board", role: "dispatcher", ceiling: {}, environment: "test", status: "pending",
      decidedByName: null, decidedAt: null, decisionReason: null, apiKeyId: null, createdAt: "2026-12-01T00:00:00Z",
    });
    expect(box("Write Billing").disabled).toBe(true);
    expect(box("Write Fuel").disabled).toBe(true);
    expect(box("Write Dispatch").disabled).toBe(false);
    expect(text()).toContain("Dispatcher cannot write Fuel");
  });
});

describe("approving and revealing", () => {
  it("asks for the password, re-runs the same create, and shows the token once", async () => {
    stepUpOwed = true;
    await open();
    await type("Token name", "Acme TMS");
    await type("Company or system", "Acme Logistics");
    await submit();
    expect($('[data-testid="step-up"]')).not.toBeNull();
    expect(sent).toHaveLength(0);
    $<HTMLButtonElement>('[data-testid="confirm"]')!.click();
    await flushPromises();
    expect(sent).toHaveLength(1);
    expect($('[data-testid="issued-token"]')?.textContent).toBe(TOKEN);
    expect(text()).toContain("only time");
  });

  it("an approval goes to the request's own approve route", async () => {
    await open({
      id: "00000000-0000-4000-8000-0000000000f1", requestedBy: null, requestedByName: "Dana", integrationName: "Acme", forCompany: "Acme",
      purpose: "Sync loads to Acme's board", role: "dispatcher", ceiling: { fuel: "none" }, environment: "test", status: "pending",
      decidedByName: null, decidedAt: null, decisionReason: null, apiKeyId: null, createdAt: "2026-12-01T00:00:00Z",
    });
    expect(box("Read Fuel").checked).toBe(false);
    await submit();
    expect(sent[0]!.path).toBe("/api/api-keys/requests/00000000-0000-4000-8000-0000000000f1/approve");
    expect(sent[0]!.body.for).toEqual({ kind: "system", partnerName: "Acme", role: "dispatcher" });
    expect(sent[0]!.body.settings.ceiling).toEqual({ fuel: "none" });
  });
});
