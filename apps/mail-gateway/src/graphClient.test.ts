import { describe, expect, it } from "vitest";
import { graphGet, MailboxRefused, type Fetch } from "./graphClient.js";

/** Shape 9's byte fetch (RW-M2): the size cap holds before the body is read, and errors keep their meaning. */

const tokens = { get: async () => "t" };
function fetchOf(status: number, headers: Record<string, string>, body: Uint8Array | null, read: { n: number }): Fetch {
  return async () => ({
    status,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    json: async () => ({ error: { code: "ErrorAccessDenied" } }),
    arrayBuffer: async () => { read.n++; return (body ?? new Uint8Array()).slice().buffer; },
  });
}

describe("graphGet.bytes", () => {
  it("returns the raw bytes of a file within the cap", async () => {
    const read = { n: 0 };
    const out = await graphGet(fetchOf(200, { "content-length": "3" }, Uint8Array.from([1, 2, 3]), read), tokens).bytes("u", 10);
    expect(out).toEqual(Uint8Array.from([1, 2, 3]));
  });

  it("answers too_large from Content-Length without reading the body", async () => {
    const read = { n: 0 };
    expect(await graphGet(fetchOf(200, { "content-length": "11" }, new Uint8Array(11), read), tokens).bytes("u", 10)).toBe("too_large");
    expect(read.n).toBe(0);
  });

  it("answers too_large when the bytes pass the cap with no Content-Length", async () => {
    expect(await graphGet(fetchOf(200, {}, new Uint8Array(11), { n: 0 }), tokens).bytes("u", 10)).toBe("too_large");
  });

  it("a refused mailbox is still MailboxRefused", async () => {
    await expect(graphGet(fetchOf(403, {}, null, { n: 0 }), tokens).bytes("u", 10)).rejects.toBeInstanceOf(MailboxRefused);
  });
});
