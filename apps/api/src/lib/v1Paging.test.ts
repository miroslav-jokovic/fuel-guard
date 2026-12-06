import { describe, it, expect } from "vitest";
import { createSupabaseRecorder } from "../testing/supabaseRecorder.js";
import { decodeV1Cursor, encodeV1Cursor, pageByChange, type ChangeOrderedQuery } from "./v1Paging.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const row = (id: string, updated_at: string) => ({ id, updated_at });

function query(rows: unknown[]) {
  const rec = createSupabaseRecorder({ tables: { t: { data: rows } } });
  const q = rec.client.from("t").select("id, updated_at") as unknown as ChangeOrderedQuery;
  return { rec, q, ops: () => rec.queries[0]!.ops.map((o) => `${o.method}(${o.args.map((a) => JSON.stringify(a)).join(",")})`) };
}

describe("v1 cursor", () => {
  it("round-trips the database's own instant, microseconds and offset kept", () => {
    const c = { updatedAt: "2026-12-02T15:04:05.123456+00:00", id: A };
    expect(decodeV1Cursor(encodeV1Cursor(c))).toEqual(c);
  });

  it("refuses anything it did not write: garbage, a bad id, or a value that would escape the filter", () => {
    expect(decodeV1Cursor("not-base64-json")).toBeNull();
    expect(decodeV1Cursor(Buffer.from(JSON.stringify({ u: "2026-12-02T15:04:05Z", i: "x" })).toString("base64url"))).toBeNull();
    const injected = Buffer.from(JSON.stringify({ u: '2026-12-02T15:04:05Z",org_id.neq.x', i: A })).toString("base64url");
    expect(decodeV1Cursor(injected)).toBeNull();
  });
});

describe("pageByChange", () => {
  const page = { limit: 2 } as const;

  it("orders by (updated_at, id), reads one row more than the page, and cursors on the last row kept", async () => {
    const { q, ops } = query([row(A, "2026-12-01T00:00:00+00:00"), row(B, "2026-12-01T00:00:00+00:00"), row(C, "2026-12-02T00:00:00+00:00")]);
    const out = await pageByChange(q, page);
    expect(out.ok && out.data.map((r) => r.id)).toEqual([A, B]);
    expect(out.ok && decodeV1Cursor(out.next_cursor!)).toEqual({ updatedAt: "2026-12-01T00:00:00+00:00", id: B });
    expect(ops()).toEqual(expect.arrayContaining(['order("updated_at",{"ascending":true})', 'order("id",{"ascending":true})', "limit(3)"]));
  });

  it("has no next cursor on the last page", async () => {
    const { q } = query([row(A, "2026-12-01T00:00:00+00:00")]);
    expect(await pageByChange(q, page)).toEqual({ ok: true, data: [row(A, "2026-12-01T00:00:00+00:00")], next_cursor: null });
  });

  it("applies updated_since inclusively and resumes strictly after the cursor's (updated_at, id)", async () => {
    const { q, ops } = query([]);
    const cursor = encodeV1Cursor({ updatedAt: "2026-12-01T00:00:00.5+00:00", id: B });
    await pageByChange(q, { limit: 2, updated_since: "2026-11-30T00:00:00Z", cursor });
    expect(ops()).toEqual(
      expect.arrayContaining([
        'gte("updated_at","2026-11-30T00:00:00Z")',
        `or("updated_at.gt.\\"2026-12-01T00:00:00.5+00:00\\",and(updated_at.eq.\\"2026-12-01T00:00:00.5+00:00\\",id.gt.${B})")`,
      ]),
    );
  });

  it("an append-only resource pages the same way by its own column: sent_at orders, filters and cursors", async () => {
    const sent = (id: string, sent_at: string) => ({ id, sent_at });
    const rec = createSupabaseRecorder({ tables: { t: { data: [sent(A, "2026-12-01T00:00:00+00:00"), sent(B, "2026-12-02T00:00:00+00:00"), sent(C, "2026-12-03T00:00:00+00:00")] } } });
    const q = rec.client.from("t").select("id, sent_at") as unknown as ChangeOrderedQuery;
    const cursor = encodeV1Cursor({ updatedAt: "2026-11-30T00:00:00+00:00", id: A });
    const out = await pageByChange<{ id: string; sent_at: string }>(q, { limit: 2, updated_since: "2026-11-29T00:00:00Z", cursor }, "sent_at");
    expect(out.ok && decodeV1Cursor(out.next_cursor!)).toEqual({ updatedAt: "2026-12-02T00:00:00+00:00", id: B });
    const ops = rec.queries[0]!.ops.map((o) => `${o.method}(${o.args.map((a) => JSON.stringify(a)).join(",")})`);
    expect(ops).toEqual(expect.arrayContaining(['gte("sent_at","2026-11-29T00:00:00Z")', 'order("sent_at",{"ascending":true})']));
    expect(ops.join(" ")).not.toContain("updated_at");
  });

  it("answers a bad cursor without reading, and a database error as an error", async () => {
    const bad = query([]);
    expect(await pageByChange(bad.q, { limit: 2, cursor: "nope" })).toMatchObject({ ok: false, code: "invalid_cursor" });
    const rec = createSupabaseRecorder({ tables: { t: { error: { message: "boom" } } } });
    const out = await pageByChange(rec.client.from("t").select("*") as unknown as ChangeOrderedQuery, page);
    expect(out).toEqual({ ok: false, code: "db_error", message: "boom" });
  });
});
