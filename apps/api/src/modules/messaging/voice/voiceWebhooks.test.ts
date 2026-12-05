import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { VOICE_SHADOW_TO } from "@silvicom/shared";
import { mountBodyParsers } from "../../../appHttp.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { createSupabaseRecorder, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { testEnv } from "../../../testing/testEnv.js";
import { voiceWebhooksRouter } from "./voiceWebhooks.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const COMM = "66666666-6666-4666-8666-666666666666";
const SID = "v3:sid-1";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const env = testEnv({ TELNYX_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).subarray(12).toString("base64") });
const ts = () => String(Math.floor(Date.now() / 1000));
const sign = (signed: string, t: string) => edSign(null, Buffer.from(`${t}|${signed}`), privateKey).toString("base64");

let rec: SupabaseRecorder;
const summarise = vi.fn(async () => "The driver said the reefer needs the engine; no stop asked.");
let server: Server;
let base: string;

function world(o: { shadow?: boolean; sid?: string | null; kinds?: string[]; transcript?: unknown } = {}) {
  const seen = new Set<string>();
  rec = createSupabaseRecorder({
    tables: {
      communications: [{ id: COMM, org_id: ORG, driver_id: DRIVER, provider_message_id: o.sid === undefined ? SID : o.sid, template_key: "idling.call", channel: "call", counterpart_address: o.shadow === false ? "+13125550100" : VOICE_SHADOW_TO }],
      communication_events: (q) => (q.filters().some((f) => f.col === "event_key") ? [] : (o.kinds ?? ["queued", "sent"]).map((kind) => ({ kind }))),
      call_transcripts: o.transcript === undefined ? [] : [o.transcript],
      drivers: [{ id: DRIVER, phone: "(312) 555-0100" }],
    },
    rpc: (_fn: string, args: unknown) => {
      const key = (args as { p_event_key: string }).p_event_key;
      if (seen.has(key)) return null;
      seen.add(key);
      return `ev-${seen.size}`;
    },
  });
}

const events = () => rec.rpcs().filter((c) => c.fn === "record_communication_event").map((c) => c.args as Record<string, unknown>);

beforeAll(async () => {
  world();
  const app = express();
  mountBodyParsers(app);
  app.use("/api/webhooks/voice", voiceWebhooksRouter({
    env: () => env,
    admin: () => rec.client,
    settle: () => ({ summarise, driverPhone: async () => "+13125550100" }),
  }));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/webhooks/voice`;
      resolve();
    });
  });
});
afterAll(() => closeTestServer(server));

const postForm = (path: string, form: string, signed = true) => {
  const t = ts();
  return fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...(signed ? { "telnyx-timestamp": t, "telnyx-signature-ed25519": sign(form, t) } : {}) }, body: form });
};
const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) => {
  const raw = JSON.stringify(body);
  const t = ts();
  return fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", "telnyx-timestamp": t, "telnyx-signature-ed25519": sign(raw, t), ...headers }, body: raw });
};

describe("/api/webhooks/voice (ORC-V1, checklist C12–C14)", () => {
  it("an unsigned callback is 401 and reads nothing; a forged signature too", async () => {
    world();
    expect((await postForm(`/status?ref=${COMM}`, `CallSid=${SID}&CallStatus=completed`, false)).status).toBe(401);
    const t = ts();
    const forged = await fetch(`${base}/tool/record_opt_out?ref=${COMM}`, { method: "POST", headers: { "content-type": "application/json", "telnyx-timestamp": t, "telnyx-signature-ed25519": sign("{}", t) }, body: "{\"what_they_said\":\"stop\"}" });
    expect(forged.status).toBe(401);
    expect(rec.queries).toEqual([]);
  });

  it("a signed form status records its kind once, and a line closed unanswered settles with its outcome", async () => {
    world({ kinds: ["queued", "sent", "no_answer"] });
    const r = await postForm(`/status?ref=${COMM}`, `CallSid=${encodeURIComponent(SID)}&CallStatus=no-answer`);
    expect(r.status).toBe(200);
    await postForm(`/status?ref=${COMM}`, `CallSid=${encodeURIComponent(SID)}&CallStatus=no-answer`); // Telnyx's duplicate
    const e = events();
    expect(e.filter((x) => x.p_event_key === "status:no-answer").map((x) => x.p_kind)).toEqual(["no_answer", "no_answer"]); // the 2nd is the RPC's no-op
    expect(e.find((x) => x.p_event_key === "call:summary")).toMatchObject({ p_kind: "completed", p_org: ORG, p_detail: { outcome: "no_answer", summary: null } });
  });

  it("binds by the SIGNED CallSid: another call's id is not recorded; a call whose dial is not settled yet is retried (503)", async () => {
    world();
    const r = await postForm(`/status?ref=${COMM}`, "CallSid=v3:someone-else&CallStatus=busy");
    expect(await r.json()).toMatchObject({ ignored: "unbound" });
    expect(events()).toEqual([]);
    world({ sid: null });
    expect((await postForm(`/status?ref=${COMM}`, `CallSid=${SID}&CallStatus=busy`)).status).toBe(503);
  });

  it("a GET is verified over its query string, and its AMD verdict lands as voicemail", async () => {
    world();
    const q = `ref=${COMM}&CallSid=${encodeURIComponent(SID)}&AnsweredBy=machine_start`;
    const t = ts();
    const r = await fetch(`${base}/texml?${q}`, { headers: { "telnyx-timestamp": t, "telnyx-signature-ed25519": sign(q, t) } });
    expect(r.status).toBe(200);
    expect(events()).toEqual([expect.objectContaining({ p_kind: "voicemail", p_event_key: "amd:machine_start" })]);
    const bad = await fetch(`${base}/texml?${q}&AnsweredBy=human`, { headers: { "telnyx-timestamp": t, "telnyx-signature-ed25519": sign(q, t) } });
    expect(bad.status).toBe(401);
  });

  it("\"stop calling\" on a real call writes the driver's calls opt-out and revokes the calls consent, before answering the tool", async () => {
    world({ shadow: false });
    const r = await postJson(`/tool/record_opt_out?ref=${COMM}`, { what_they_said: "Stop calling me." }, { "x-telnyx-call-control-id": SID });
    expect(await r.json()).toEqual({ result: "recorded" });
    expect(rec.forTable("driver_message_optouts")[0]!.write?.payload).toMatchObject({ org_id: ORG, driver_id: DRIVER, category: "idling", channel: "calls", state: "opted_out", source: "call" });
    expect(rec.forTable("driver_contact_consents")[0]!.write?.payload).toMatchObject({ org_id: ORG, driver_id: DRIVER, phone: "+13125550100", channel: "calls", state: "revoked", method: "call", words: "Stop calling me." });
    expect(events()).toEqual([expect.objectContaining({ p_kind: "opted_out", p_event_key: "optout:tool" })]);
  });

  it("on a Shadow call the speaker was the office tester: the stop is a fact on the call, never the driver's opt-out", async () => {
    world({ shadow: true });
    await postJson(`/tool/record_opt_out?ref=${COMM}`, { what_they_said: "stop calling" });
    expect(rec.forTable("driver_message_optouts")).toEqual([]);
    expect(rec.forTable("driver_contact_consents")).toEqual([]);
    expect(events()[0]).toMatchObject({ p_kind: "opted_out", p_detail: { shadow: true, wouldOptOutDriver: DRIVER } });
  });

  it("a conversation's end keeps the stripped transcript, scans the driver's words for a stop, and writes our summary once", async () => {
    const lines = [{ who: "assistant", text: "Is there a reason it needs to run?" }, { who: "driver", text: "Don't call me about this." }];
    world({ shadow: false, kinds: ["queued", "sent", "answered", "completed"], transcript: { lines, stripped: 1 } });
    const messages = [
      { role: "assistant", content: "<thinking>ask</thinking>Is there a reason it needs to run?" },
      { role: "user", content: "Don't call me about this." },
    ];
    const r = await postJson(`/conversation?ref=${COMM}`, { CallSid: SID, EventType: "conversation_ended", Messages: JSON.stringify(messages) });
    expect(r.status).toBe(200);
    expect(rec.forTable("call_transcripts").find((q) => q.write?.method === "insert")?.write?.payload).toEqual({ org_id: ORG, communication_id: COMM, lines, stripped: 1 });
    expect(rec.forTable("driver_message_optouts")[0]!.write?.payload).toMatchObject({ channel: "calls", source: "call" });
    expect(events().map((e) => e.p_event_key)).toEqual(["optout:scan", "call:summary"]);
    expect(events()[1]).toMatchObject({ p_detail: { outcome: "answered", optedOut: true, summary: "The driver said the reefer needs the engine; no stop asked.", lines: 2 } });
  });

  it("a redacted conversation (retention off) writes no transcript and still settles", async () => {
    world({ kinds: ["queued", "sent", "answered"] });
    await postJson(`/conversation?ref=${COMM}`, { CallSid: SID, EventType: "conversation_ended", Messages: "<REDACTED>" });
    expect(rec.forTable("call_transcripts").filter((q) => q.write)).toEqual([]);
    expect(events()).toEqual([expect.objectContaining({ p_event_key: "call:summary", p_detail: expect.objectContaining({ outcome: "answered", lines: 0 }) })]);
  });
});
