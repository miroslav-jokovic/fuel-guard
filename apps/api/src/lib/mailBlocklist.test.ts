import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadEnv } from "../env.js";
import { clearMailBlock, listBlockedAddresses, unblockAddress } from "./mailBlocklist.js";

/**
 * Brevo's blocklist (2026-11-28: one hard bounce on 2026-10-05 silently dropped seven weeks of the owner's mail, and
 * then the sign-in code). Brevo is faked at `fetch`, so what is held is the request this file actually makes.
 */
const brevo = loadEnv({ NODE_ENV: "test", MAIL_PROVIDER: "brevo", BREVO_API_KEY: "k-test" } as NodeJS.ProcessEnv);
const resend = loadEnv({ NODE_ENV: "test", MAIL_PROVIDER: "resend", RESEND_API_KEY: "r-test" } as NodeJS.ProcessEnv);

let calls: Array<{ url: string; method: string; key: string | null }>;
let pages: unknown[][];
let listStatus: number;
let deleteStatus: number;

beforeEach(() => {
  calls = [];
  pages = [[{ email: "Miki@Silvicominc.com", reason: { code: "hardBounce" }, blockedAt: "2026-10-05T20:08:39.000+02:00" }]];
  listStatus = 200;
  deleteStatus = 204;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, key: (init.headers as Record<string, string>)["api-key"] ?? null });
    if (method === "DELETE") return new Response(null, { status: deleteStatus });
    if (listStatus !== 200) return new Response("{}", { status: listStatus });
    return Response.json({ contacts: pages.shift() ?? [] });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("listBlockedAddresses", () => {
  it("reads Brevo's list with the account key, lower-casing each address", async () => {
    expect(await listBlockedAddresses(brevo)).toEqual([
      { email: "miki@silvicominc.com", reason: "hardBounce", blockedAt: "2026-10-05T20:08:39.000+02:00" },
    ]);
    expect(calls).toEqual([{ url: "https://api.brevo.com/v3/smtp/blockedContacts?limit=100&offset=0", method: "GET", key: "k-test" }]);
  });

  it("pages until a page comes back short", async () => {
    pages = [Array.from({ length: 100 }, (_, i) => ({ email: `a${i}@x.test`, reason: { code: "hardBounce" } })), [{ email: "last@x.test" }]];
    const list = await listBlockedAddresses(brevo);
    expect(list).toHaveLength(101);
    expect(calls.map((c) => c.url.split("?")[1])).toEqual(["limit=100&offset=0", "limit=100&offset=100"]);
  });

  it("says it cannot know — never 'nothing is blocked' — when Brevo fails or another provider sends", async () => {
    listStatus = 500;
    expect(await listBlockedAddresses(brevo)).toBeNull();
    expect(await listBlockedAddresses(resend)).toBeNull();
  });
});

describe("unblockAddress", () => {
  it("DELETEs the one address, encoded, and is true only on Brevo's 204", async () => {
    expect(await unblockAddress(brevo, "miki+staging@silvicominc.com")).toBe(true);
    expect(calls[0]).toEqual({ url: "https://api.brevo.com/v3/smtp/blockedContacts/miki%2Bstaging%40silvicominc.com", method: "DELETE", key: "k-test" });
    deleteStatus = 400;
    expect(await unblockAddress(brevo, "x@x.test")).toBe(false);
  });
});

describe("clearMailBlock", () => {
  it("an address not on the list: clear, and nothing is removed", async () => {
    expect(await clearMailBlock(brevo, "ana@example.test")).toEqual({ state: "clear" });
    expect(calls.filter((c) => c.method === "DELETE")).toEqual([]);
  });

  it("an address on the list, whatever its case: taken off, with Brevo's reason kept", async () => {
    const r = await clearMailBlock(brevo, "MIKI@silvicominc.com");
    expect(r).toEqual({ state: "unblocked", was: { email: "miki@silvicominc.com", reason: "hardBounce", blockedAt: "2026-10-05T20:08:39.000+02:00" } });
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });

  it("on the list and Brevo will not remove it: blocked", async () => {
    deleteStatus = 500;
    expect((await clearMailBlock(brevo, "miki@silvicominc.com")).state).toBe("blocked");
  });

  it("the list cannot be read: unknown, so the caller sends as it did before this existed", async () => {
    listStatus = 503;
    expect(await clearMailBlock(brevo, "miki@silvicominc.com")).toEqual({ state: "unknown" });
  });
});
