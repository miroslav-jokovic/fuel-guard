import { afterEach, describe, expect, it, vi } from "vitest";
import { VOICE_SHADOW_TO } from "@silvicom/shared";
import { dialAiCall, type VoiceConfig } from "./telnyxVoice.js";

const cfg: VoiceConfig = { apiKey: "k", appId: "app-1", assistantId: "a-1", assistantVersion: "v1", from: "+18775030525", callbackBase: "https://x.example/api/webhooks/voice" };
const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

afterEach(() => vi.restoreAllMocks());

describe("dialAiCall (ORC-V1)", () => {
  it("refuses, before Telnyx, any number but the office test phone — a driver is never rung in V1", async () => {
    const f = reply(200, { call_sid: "s" });
    await expect(dialAiCall(cfg, "+13125550100", "ref", {}, f)).rejects.toThrow(/only the office test phone/);
    expect(f).not.toHaveBeenCalled();
  });

  it("a refusal is certain and a 5xx, a timeout or an id-less 2xx is uncertain (never re-dialled, D-ORC15)", async () => {
    expect(await dialAiCall(cfg, VOICE_SHADOW_TO, "r", {}, reply(200, { call_sid: "v3:x" }))).toEqual({ ok: true, callSid: "v3:x" });
    expect(await dialAiCall(cfg, VOICE_SHADOW_TO, "r", {}, reply(422, { errors: [{ title: "Invalid", detail: "To" }] }))).toEqual({ ok: false, uncertain: false, status: 422, detail: "Invalid: To" });
    expect(await dialAiCall(cfg, VOICE_SHADOW_TO, "r", {}, reply(503, {}))).toMatchObject({ ok: false, uncertain: true });
    expect(await dialAiCall(cfg, VOICE_SHADOW_TO, "r", {}, reply(200, {}))).toMatchObject({ ok: false, uncertain: true });
    expect(await dialAiCall(cfg, VOICE_SHADOW_TO, "r", {}, vi.fn(async () => { throw new Error("timeout"); }))).toMatchObject({ ok: false, uncertain: true });
  });
});
