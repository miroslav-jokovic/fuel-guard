// ORC-O1 (D-ORC77a): the AI worker's one log line per turn, beside the tick's (`scheduler.ts`, D-ORC42).
//
// ONE JSON object per line — `{"opsMetric":"turn",…}` — so CloudWatch metric filters on `/silvicom/<env>` read each
// field with `$.<field>` (infra/server/cloudwatch/ops-workers.sh), exactly as they read the tick's. A prefix before
// the JSON (`[ops] turn {…}`, ORC-W1's first cut) makes the event unreadable to a JSON filter, so there is none.
// Every field an alarm reads is a NUMBER, because a metric filter publishes numbers: `fallback` and `modelFallback`
// are 0/1, so a sum over an hour divided by `turns` is a rate.
//
// A turn that never reached the model (no key, budget spent) writes its line too, with 0 rounds: the fallback-rate
// alarm must count the turns the model never saw, or "every turn fell back on budget" would read as no turns at all.

export interface OpsTurnMetricLine {
  opsMetric: "turn";
  /** 1 per line: the denominator of the fallback rate. */
  turns: 1;
  orgId: string;
  playbook: string;
  runId: string;
  model: string;
  rounds: number;
  toolCalls: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costMicroUsd: number;
  /** Model time summed over the turn's rounds (ms); its p95 is the latency alarm's. */
  latencyMs: number;
  stopReason: string | null;
  /** 1 when the turn ended with the code rule deciding (D-ORC54): any failure, before or after the model. */
  fallback: 0 | 1;
  /** 1 when Anthropic's server-side fallback answered instead of the requested model (D-ORC66). */
  modelFallback: 0 | 1;
  /** The org's AI spend today, this turn included, as a percent of its daily ceiling (D-ORC67). */
  budgetUsedPct: number;
  toolErrors: number;
  /** `decided`, `stopped`, or `failed:<reason>` (`OPS_TURN_FAILURES`). */
  result: string;
}

export function writeTurnMetric(line: OpsTurnMetricLine): void {
  console.log(JSON.stringify(line));
}

export const budgetPct = (spentMicroUsd: number, ceilingMicroUsd: number): number =>
  ceilingMicroUsd > 0 ? Math.round((100 * spentMicroUsd) / ceilingMicroUsd) : 100;
