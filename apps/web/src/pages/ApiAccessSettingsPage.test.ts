import { beforeEach, describe, expect, it, vi } from "vitest";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach } from "vitest";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { createRouter, createMemoryHistory } from "vue-router";

/**
 * Settings › API access (INTEGRATION-API-PLAN D-API19, D-API20): an admin sees Tokens, Requests with the
 * number waiting, and Activity, and creates tokens; anyone else sees their own requests and may ask.
 * No Webhooks tab before API-6.
 */
const session = vi.hoisted(() => ({ admin: true }));
vi.mock("@/stores/session", () => ({ useSessionStore: () => session }));
vi.mock("@/stores/toast", () => ({ useToastStore: () => ({ success: vi.fn(), error: vi.fn() }) }));
const urls = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (url: string) => {
    urls.push(url);
    if (url.startsWith("/api/api-keys/requests")) {
      return { ok: true, status: 200, data: { requests: [{ id: "r1", status: "pending", integrationName: "Acme", ceiling: {}, role: "dispatcher" }, { id: "r2", status: "declined", integrationName: "Old", ceiling: {}, role: "auditor" }] } };
    }
    if (url === "/api/members") return { ok: true, status: 200, data: { members: [] } };
    return { ok: true, status: 200, data: { tokens: [], usage: [] } };
  }),
}));

enableAutoUnmount(afterEach);
beforeEach(() => {
  urls.length = 0;
});

async function render() {
  const { default: Page } = await import("./ApiAccessSettingsPage.vue");
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/settings/api", component: Page }] });
  await router.push("/settings/api");
  const w = mount(Page, {
    global: {
      plugins: [router, [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }]],
      stubs: { PageHeader: { template: "<div><slot name='actions' /></div>" }, TokensTab: true, ActivityTab: true, CreateTokenDrawer: true, RequestAccessDrawer: true },
    },
  });
  await flushPromises();
  return w;
}

const tabs = (w: Awaited<ReturnType<typeof render>>) => w.findAll('[role="tab"]').map((t) => t.text().replace(/\s+/g, " ").trim());

describe("who sees what", () => {
  it("an admin: Tokens, Requests with the number waiting, Activity — and Create token", async () => {
    session.admin = true;
    const w = await render();
    expect(tabs(w)).toEqual(["Tokens", "Requests 1", "Activity"]);
    expect(w.text()).toContain("Create token");
    expect(w.text()).not.toContain("Webhooks");
    expect(urls).toContain("/api/members");
  });

  it("anyone else: their own requests and the request form, never the member list", async () => {
    session.admin = false;
    const w = await render();
    expect(tabs(w)).toEqual(["My requests"]);
    expect(w.text()).toContain("Request API access");
    expect(w.text()).not.toContain("Create token");
    expect(urls).not.toContain("/api/members");
    expect(urls).not.toContain("/api/api-keys");
  });
});
