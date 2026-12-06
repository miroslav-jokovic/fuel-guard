// src/orchestration/ — ORC-V1's live test call, run by hand (the step's acceptance: "one live test call"; checklist E).
// It places ONE call, and every call V1 can place rings only the office test phone (VOICE_SHADOW_TO).
//
//   Office test (fixed test facts, no driver; exercises webhooks, signatures, outcome kinds and the transcript):
//     node --env-file=<api .env> --import tsx src/orchestration/voiceTestCall.ts --org <orgId> --user <userId>
//   A real problem, every checklist-A gate asked about the REAL driver, the phone still the office's:
//     … voiceTestCall.ts --org <orgId> --driver <driverId> --run <opsRunId> [--case <followUpId>] --truck 4411 --place "Love's, Joliet IL" \
//       --minutes 40 --first Sam [--vehicle <vehicleId>]
//
// ⚠ It places a real Telnyx call that costs money (6–13 ¢). The coordinator's rule: confirm with the owner first.
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadEnv } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { callDriver, officeTestCall } from "../modules/messaging/index.js";
import { voiceRails } from "./voiceRails.js";

async function main(): Promise<void> {
  const { values: a } = parseArgs({
    options: {
      org: { type: "string" }, user: { type: "string" }, driver: { type: "string" }, run: { type: "string" }, case: { type: "string" }, vehicle: { type: "string" },
      truck: { type: "string" }, place: { type: "string" }, minutes: { type: "string" }, first: { type: "string" },
    },
  });
  if (!a.org) throw new Error("--org is required");
  if (!a.driver && !a.user) throw new Error("--user (the office member placing the test call) is required");
  const env = loadEnv(process.env);
  const admin = getSupabaseAdmin(env);
  const rails = voiceRails(admin);
  if (a.driver && !a.run) throw new Error("--run (the worker's run the call is about, D-ORC119) is required with --driver");
  const out = a.driver
    ? await callDriver(admin, env, { orgId: a.org, policyRef: "person:voice-test", rails }, {
        driverId: a.driver, callId: randomUUID(), runId: a.run ?? "", caseId: a.case ?? null, vehicleId: a.vehicle ?? null, templateKey: "idling.call",
        facts: { truck: a.truck ?? "", place: a.place ?? "", idleMinutes: Number(a.minutes), driverFirstName: a.first ?? "" },
      })
    : await officeTestCall(admin, env, { orgId: a.org, userId: a.user ?? "", rails });
  console.log(JSON.stringify(out));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main().catch((e) => { console.error(e); process.exit(1); });
