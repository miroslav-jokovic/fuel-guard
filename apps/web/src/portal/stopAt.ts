import { untilStop } from "./signal";

/**
 * Pause exactly at a question stop. `timeupdate` comes only every ~250 ms, so it (and play/seeked) sets a
 * timer for the rest of the way (untilStop); the timer reads the film's own clock again before it calls
 * `atStop`. The old check (`now ≥ end − 250` on timeupdate) paused up to half a second early and cut the
 * narrator's last word in 8 of the 27 Samsara parts (measured 2026-12-03). `ended` covers a stop at the
 * film's very end.
 */
export function watchStop(v: HTMLVideoElement, endMs: number, atStop: () => void, signal: AbortSignal): void {
  let timer: number | undefined;
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    window.clearTimeout(timer);
    atStop();
  };
  const arm = () => {
    window.clearTimeout(timer);
    if (done || v.paused || v.seeking) return;
    const wait = untilStop(v.currentTime * 1000, endMs, v.playbackRate);
    if (wait === 0) return fire();
    timer = window.setTimeout(arm, Math.max(10, wait - 15));
  };
  for (const k of ["play", "timeupdate", "seeked"] as const) v.addEventListener(k, arm, { signal });
  v.addEventListener("pause", () => window.clearTimeout(timer), { signal });
  v.addEventListener("ended", fire, { signal });
  signal.addEventListener("abort", () => window.clearTimeout(timer));
}
