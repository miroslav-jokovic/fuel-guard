import { GetParameterCommand, GetParametersByPathCommand, SSMClient } from "@aws-sdk/client-ssm";
import { GetWebIdentityTokenCommand, STSClient } from "@aws-sdk/client-sts";
import postgres from "postgres";
import { pgDoor, type Sql, type SqlJson } from "./door.js";
import { graphGet } from "./graphClient.js";
import { graphWrite } from "./graphWrite.js";
import { consoleLogger, errorClass } from "./log.js";
import { runCycle } from "./runCycle.js";
import { secretSignInFrom, type SecretSignIn } from "./secretSignIn.js";
import { federatedTokens, secretTokens } from "./token.js";

/**
 * The Lambda host (D-BMR1): builds the deps and calls `runCycle`. Nothing here decides anything.
 *
 * Settings come from Parameter Store under MAILGW_PARAM_PATH (setup.sh): DATABASE_URL (db-login.sh),
 * TENANT_ID, CLIENT_ID, CANARY_MAILBOX. Badge 2 has no Microsoft secret. The one exception is the
 * WORKAROUND sign-in (D-BMR16, `secretSignIn.ts` says when it is allowed): CLIENT_SECRET_PARAM holds the
 * NAME of the app server's own EFS_GRAPH_CLIENT_SECRET parameter, never a value, and SECRET_CLIENT_ID the
 * EFS registration's id. The secret is read at each token renewal (so a rotation is picked up within the
 * hour) and kept only in this call's memory; the role may read that one parameter and no other outside
 * its own path (setup.sh). Without both, the gateway signs in exactly as before, with no secret.
 * They are read once per cold start; a rotated database password reaches the next cold start.
 *
 * The invoke payload is ignored: the schedule sends `{}`, and P4's wake-up invoke sends nothing
 * either (D-BMR11). No caller can steer a run.
 *
 * The commit is built into the bundle (build.mjs, `__MAILGW_COMMIT__`) and lands on the heartbeat row
 * (§6 Verify) — one value, the same in both environments, so no setting has to carry it.
 */

declare const __MAILGW_COMMIT__: string | undefined;
const COMMIT = typeof __MAILGW_COMMIT__ === "string" ? __MAILGW_COMMIT__ : "";

type Settings = { DATABASE_URL: string; TENANT_ID: string; CLIENT_ID: string; CANARY_MAILBOX: string; CLIENT_SECRET_PARAM?: string; SECRET_CLIENT_ID?: string };
type Loaded = { settings: Settings; secret: SecretSignIn | null; sql: ReturnType<typeof postgres> };
let ready: Promise<Loaded> | null = null;

async function load(): Promise<Loaded> {
  const path = process.env.MAILGW_PARAM_PATH;
  if (!path) throw new Error("MAILGW_PARAM_PATH is not set");
  const ssm = new SSMClient({});
  const got: Record<string, string> = {};
  let NextToken: string | undefined;
  do {
    const r = await ssm.send(new GetParametersByPathCommand({ Path: path, WithDecryption: true, NextToken }));
    for (const p of r.Parameters ?? []) if (p.Name && p.Value) got[p.Name.slice(path.length + 1)] = p.Value;
    NextToken = r.NextToken;
  } while (NextToken);
  for (const k of ["DATABASE_URL", "TENANT_ID", "CLIENT_ID", "CANARY_MAILBOX"] as const) {
    if (!got[k]) throw new Error(`parameter ${k} is missing`);
  }
  const settings = got as Settings;
  // Before the database connection: a refused secret configuration runs nothing at all.
  const secret = secretSignInFrom(path, settings);
  // Transaction pooler: no prepared statements (D-BMR2); one connection, closed when idle.
  // One query on the wire at a time (`max_pipeline: 1`, 2026-12-09). postgres.js pipelines up to 100 queries on
  // a connection by default, and the cycle reads four mailboxes at once over this one connection. Through
  // Supavisor's transaction mode the pipelined messages stalled. The database showed the gateway's session
  // "active, waiting for the client" (ClientRead) for 24 s inside `mailgw_record_messages`. statement_timeout
  // never fires there, so the run waited until Lambda killed it at 50 s. That was nearly every run since go-live,
  // and the 12 s call limit (#3209) did not change it, because it was never Graph. The queries now queue in the client.
  const sql = postgres(settings.DATABASE_URL, { prepare: false, max: 1, max_pipeline: 1, idle_timeout: 20, connect_timeout: 10 });
  return { settings, secret, sql };
}

/**
 * Every outside call has a time limit (2026-12-09). Before this, no Graph, token or Microsoft write call had one.
 * One stalled request held the run until Lambda killed it at 50 s. The run's 25 s budget is checked only
 * between pages, so it never got a turn: no cycle ended, no counts were written, and Lambda's retry of the
 * timed-out run piled onto the lease. 12 s lets a 50-message page or a bill file arrive, and keeps the worst
 * case (one call started at 24.9 s) at about 37 s, with time left to record the run's end.
 */
export const CALL_TIMEOUT_MS = 12_000;
export const timedFetch: typeof fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });

export async function handler(): Promise<{ outcome: string }> {
  try {
    ready ??= load().catch((e) => { ready = null; throw e; });
    const { settings, secret, sql } = await ready;
    // GetWebIdentityToken is served only by regional STS endpoints (V7), so the endpoint is pinned.
    const sts = new STSClient({ endpoint: `https://sts.${process.env.AWS_REGION}.amazonaws.com` });
    const tokens = secret ? secretTokens({
      tenantId: settings.TENANT_ID,
      clientId: secret.clientId,
      now: () => new Date(),
      secret: async () => {
        const r = await new SSMClient({}).send(new GetParameterCommand({ Name: secret.parameter, WithDecryption: true }));
        if (!r.Parameter?.Value) throw new Error("no secret");
        return r.Parameter.Value;
      },
      post: (url, body) => timedFetch(url, { method: "POST", body }),
    }) : federatedTokens({
      tenantId: settings.TENANT_ID,
      clientId: settings.CLIENT_ID,
      now: () => new Date(),
      awsToken: async (req) => {
        const r = await sts.send(new GetWebIdentityTokenCommand({ Audience: [req.audience], SigningAlgorithm: req.signingAlgorithm, DurationSeconds: req.durationSeconds }));
        if (!r.WebIdentityToken) throw new Error("no token");
        return r.WebIdentityToken;
      },
      post: (url, body) => timedFetch(url, { method: "POST", body }),
    });
    const outcome = await runCycle({
      door: pgDoor(sql as unknown as Sql, ((v: unknown) => sql.json(v as never)) as SqlJson),
      graph: graphGet((url, init) => timedFetch(url, init), tokens),
      write: graphWrite((url, init) => timedFetch(url, init), tokens),
      log: consoleLogger,
      now: () => new Date(),
      commit: COMMIT,
      canaryMailbox: settings.CANARY_MAILBOX,
      secretSignIn: secret !== null,
    });
    return { outcome };
  } catch (e) {
    consoleLogger({ event: "cycle_error", class: errorClass(e) });
    // Rethrown so Lambda counts an Error and the alarm (≥3 in 15 min) can fire. Deliberately WITHOUT
    // `cause`: Lambda writes a thrown error to the log group, and the original's message can hold a
    // mailbox address or Graph's error text — only the class name may leave this function (§6 Logs).
    // eslint-disable-next-line preserve-caught-error -- the cause is withheld on purpose, see above
    throw new Error(`mail gateway cycle failed: ${errorClass(e)}`);
  }
}
