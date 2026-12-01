import type {
  TrainingAnswerResult,
  TrainingPortalFilm,
  TrainingPortalHome,
  TrainingPortalPractice,
  TrainingPortalQuiz,
  TrainingPracticeResult,
} from "@silvicom/shared";
import type { SimInput } from "@silvicom/shared/sim";
import { mergeQueued, type QueuedSpan } from "./signal";

/**
 * The driver's page talking to `/api/public/training/:token` (D-TR2). Only TYPES come from
 * `@silvicom/shared` — no runtime code — so the page stays small (D-TR12).
 *
 * ── NO SIGNAL DOES NOT LOSE WORK (§8.2 rule 5) ─────────────────────────────────────────────────
 * Watched spans that fail to send wait in localStorage and go when the connection returns. An answer
 * that fails to send waits too: the page says it is saved and moves on, and the feedback arrives with
 * the signal. Nothing is graded on the phone, so nothing waits that the server has not seen.
 */

export class LinkError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * True for a failure worth waiting out: no network, or an answer that is not the training server's
 * verdict — a 5xx (a proxy or a deploy in its restart minute) or a 429 (the link's limiter). Those keep
 * the work queued. Only a 4xx refusal is final, and only that drops a queued span.
 */
export const isOffline = (e: unknown): boolean => !(e instanceof LinkError) || e.status >= 500 || e.status === 429;

export function createApi(token: string, store: Storage = localStorage) {
  const base = `/api/public/training/${token}`;
  const spanKey = `training:${token}:spans`;
  const answerKey = `training:${token}:answers`;

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    // `keepalive` lets a report leave while the tab closes or the phone locks (D-TR20); bodies here are tiny.
    const res = await fetch(`${base}${path}`, { ...init, headers: { "content-type": "application/json" }, cache: "no-store", keepalive: init.method === "POST" });
    const body = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
    if (!res.ok) throw new LinkError(body?.error?.message ?? "Something went wrong. Try again.", body?.error?.code ?? "error", res.status);
    return body as T;
  }

  const read = <T>(key: string): T[] => {
    try {
      return JSON.parse(store.getItem(key) ?? "[]") as T[];
    } catch {
      return [];
    }
  };
  const write = (key: string, v: unknown[]) => (v.length ? store.setItem(key, JSON.stringify(v)) : store.removeItem(key));

  /** Send every waiting span, oldest first; stop at the first that cannot go. */
  async function flushSpans(): Promise<void> {
    const waiting = mergeQueued(read<QueuedSpan>(spanKey));
    while (waiting.length) {
      try {
        await call("/progress", { method: "POST", body: JSON.stringify(waiting[0]) });
      } catch (e) {
        if (isOffline(e)) break; // try again when the signal is back; a refusal is dropped
      }
      waiting.shift();
    }
    write(spanKey, waiting);
  }

  return {
    home: () => call<TrainingPortalHome>(""),
    film: (versionId: string) => call<TrainingPortalFilm>(`/films/${versionId}`),
    quiz: (versionId: string) => call<TrainingPortalQuiz>(`/films/${versionId}/quiz`, { method: "POST" }),

    /** Report one played span; on no signal, keep it for later. Returns the film's status when sent. */
    async progress(span: QueuedSpan): Promise<string | null> {
      write(spanKey, [...read<QueuedSpan>(spanKey), span]);
      await flushSpans();
      return read<QueuedSpan>(spanKey).length ? null : "sent";
    },

    /**
     * Answer one question — a letter, or (a tap question, 0678) one tap per screen in the screen's own
     * pixels. `null` = no signal; the answer waits and goes with `flushAnswers`.
     */
    async answer(attemptId: string, questionId: string, given: { choiceId: string } | { taps: Array<{ x: number; y: number }> }): Promise<TrainingAnswerResult | null> {
      const body = { attemptId, questionId, ...given };
      try {
        return await call<TrainingAnswerResult>("/answers", { method: "POST", body: JSON.stringify(body) });
      } catch (e) {
        if (!isOffline(e)) throw e;
        write(answerKey, [...read(answerKey), body]);
        return null;
      }
    },

    /** Start or resume the lesson's practice (0678, SAMSARA-DRIVER-APP-TRAINING-PLAN §11.4). */
    practice: (versionId: string) => call<TrainingPortalPractice>(`/films/${versionId}/practice`, { method: "POST" }),

    /**
     * The practice's whole tap log so far. It is saved on the phone first (`practiceKey`), so a driver
     * who loses signal mid-task loses nothing; the server answers with its own verdict from a replay.
     * `null` = no signal: the log waits and goes with the next call.
     */
    async practiceLog(runId: string, inputs: SimInput[], finish: boolean): Promise<TrainingPracticeResult | null> {
      store.setItem(`training:${token}:practice:${runId}`, JSON.stringify({ inputs, finish }));
      try {
        const out = await call<TrainingPracticeResult>(`/practice-runs/${runId}`, { method: "POST", body: JSON.stringify({ inputs, finish }) });
        store.removeItem(`training:${token}:practice:${runId}`);
        return out;
      } catch (e) {
        if (!isOffline(e)) throw e;
        return null;
      }
    },
    /** A practice log saved on this phone and not yet sent, if any. */
    savedPracticeLog: (runId: string): { inputs: SimInput[]; finish: boolean } | null => {
      try {
        return JSON.parse(store.getItem(`training:${token}:practice:${runId}`) ?? "null");
      } catch {
        return null;
      }
    },

    /** Send waiting answers; returns each one's result, in order, for those that went. */
    async flushAnswers(): Promise<Array<{ questionId: string; result: TrainingAnswerResult }>> {
      const waiting = read<{ attemptId: string; questionId: string; choiceId?: string; taps?: Array<{ x: number; y: number }> }>(answerKey);
      const done: Array<{ questionId: string; result: TrainingAnswerResult }> = [];
      while (waiting.length) {
        const a = waiting[0]!;
        try {
          done.push({ questionId: a.questionId, result: await call<TrainingAnswerResult>("/answers", { method: "POST", body: JSON.stringify(a) }) });
        } catch (e) {
          if (isOffline(e)) break;
        }
        waiting.shift();
      }
      write(answerKey, waiting);
      return done;
    },

    flushSpans,
    pending: () => read(spanKey).length + read(answerKey).length,
  };
}

export type PortalApi = ReturnType<typeof createApi>;
