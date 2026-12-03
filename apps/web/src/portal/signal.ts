/**
 * Weak-signal rules for the driver's training page (SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS §8.2, D-TR4).
 * Pure, so each is tested without a browser.
 */

/** What the browser says about the connection (`navigator.connection`, where it exists — Chrome, Android). */
export interface ConnectionHint {
  effectiveType?: string;
  /** Megabits per second, the browser's estimate. */
  downlink?: number;
  saveData?: boolean;
}

export type DataMode = "low" | "normal";

/**
 * Which rendition to play. A rendition is named by its SHORT side (480, 720, 1080, or a portrait screen
 * recording's own width — transcode.ts since PR 2918). So:
 *   · "Low data" picked by the driver, Data Saver on, or 2G/3G → the smallest (film 01's 480 is 48 kbps).
 *   · A fast 4G (≥ 5 Mbps) → the sharpest.
 *   · Otherwise, including a browser that says nothing about its network (every iPhone) → the smallest
 *     copy at least as sharp as the screen shows it: `screenPx`, the screen's short side in device pixels.
 *     Until 2026-12-03 this case took "the first copy ≥ 540", so an iPhone (1170 px across) played the
 *     720 copy of an 800-px Samsara recording stretched 1.6× — the owner's "blurry, not sharp". Film 01's
 *     1080 is 180 kbps, still well inside what a phone with any coverage carries.
 */
export function pickHeight(available: readonly number[], mode: DataMode, hint: ConnectionHint | null, screenPx = 1080): number | null {
  const hs = [...available].sort((a, b) => a - b);
  if (hs.length === 0) return null;
  const smallest = hs[0]!;
  const largest = hs[hs.length - 1]!;
  if (mode === "low" || hint?.saveData) return smallest;
  const t = hint?.effectiveType;
  if (t === "slow-2g" || t === "2g" || t === "3g") return smallest;
  if (t === "4g" && (hint?.downlink ?? 0) >= 5) return largest;
  return hs.find((h) => h >= screenPx * 0.9) ?? largest;
}

/** The screen's short side in device pixels — the most a film's short side is ever shown at (full screen). */
export const screenShortPx = (w: number, h: number, dpr: number): number => Math.round(Math.min(w, h) * (dpr > 0 ? dpr : 1));

/**
 * How long until the film reaches its stop, in wall-clock ms, or 0 when it is there. The page pauses on a
 * timer set from this, not on `timeupdate`, which fires only every ~250 ms: the old check (`now ≥ end − 250`)
 * paused up to half a second early, and in 8 of the 27 Samsara parts the narrator was still finishing his
 * last word then (measured 2026-12-03). 30 ms is one frame — no word is that short.
 */
export const untilStop = (nowMs: number, endMs: number, rate = 1): number => {
  const left = endMs - nowMs;
  return left <= 30 ? 0 : left / (rate > 0 ? rate : 1);
};

/** One played span waiting to be sent. */
export interface QueuedSpan {
  versionId: string;
  fromMs: number;
  toMs: number;
  positionMs: number;
}

/**
 * Join spans of one film that follow on from each other (a gap under 2 s) into one, so a stretch played
 * with no signal goes up as ONE report when signal returns. The server accepts a span no longer than the
 * time since its previous report; one long span after a long silence passes, ten short ones a millisecond
 * apart would not.
 */
export function mergeQueued(spans: readonly QueuedSpan[]): QueuedSpan[] {
  const out: QueuedSpan[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && last.versionId === s.versionId && s.fromMs >= last.fromMs && s.fromMs <= last.toMs + 2000) {
      last.toMs = Math.max(last.toMs, s.toMs);
      last.positionMs = s.positionMs;
    } else out.push({ ...s });
  }
  return out;
}

/**
 * The driver never moves the film (owner, 2026-11-28, D-TR20): no scrubbing back or forward. The page
 * itself moves it in three cases — where it resumes, the start of a part to watch again, and putting it
 * back after the phone's own full-screen player was dragged — and only a seek to where the page asked
 * stands. 1 s of slack, because a browser lands on the nearest frame, not the exact millisecond.
 */
export const seekIsOurs = (landedMs: number, askedMs: number | null): boolean => askedMs !== null && Math.abs(landedMs - askedMs) < 1000;

/**
 * Where a film picks up when the driver comes back (D-TR20): a few seconds before where it stopped, so
 * the sentence that was cut off is heard again, but never before the part being watched (`floorMs`) and
 * never so near the end that the page lands on the last frame.
 */
export const RESUME_BACK_MS = 3000;
export function resumeAt(positionMs: number, floorMs: number, durationMs: number): number {
  const at = Math.max(floorMs, positionMs - RESUME_BACK_MS, 0);
  return Math.min(at, Math.max(0, durationMs - RESUME_BACK_MS - 1000));
}

/** "3:24" from milliseconds. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "2.1 MB" from bytes. */
export const megabytes = (bytes: number): string => `${(bytes / 1048576).toFixed(1)} MB`;
