import "virtual:portal-tokens.css";
import "./portal.css";
import type { TrainingAnswerFeedback, TrainingPortalFilm, TrainingPortalHome, TrainingPortalQuiz } from "@silvicom/shared";
import { createApi, LinkError, type PortalApi } from "./api";
import { showPractice, type PracticeDeps } from "./practiceScreen";
import { clock, megabytes, pickHeight, resumeAt, screenShortPx, seekIsOurs, untilStop, type ConnectionHint, type DataMode } from "./signal";
import { tapQuestion } from "./tapScreens";

/**
 * The driver's safety-training page, `/t/:token` (SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS §8–§9, D-TR2/4/7/8).
 *
 * ── WHY THIS IS NOT THE MAIN APP ───────────────────────────────────────────────────────────────
 * A driver taps a text on a truck-stop's edge of coverage. The office app's first load is the router,
 * the query client, the Supabase client and the design system — far past D-TR12's budget. This page is
 * its own Vite entry (`t.html`): plain TypeScript, the design system's colour tokens, the phone's own
 * fonts, and nothing else. `lint:training-page` holds it under budget.
 *
 * The flow (SEGMENT-QUIZ D-TR13–D-TR15): list → film, which pauses at the end of each segment → that
 * segment's questions, all right to go on (the reason after a right answer, nothing after a wrong one)
 * → on with the film, or the segment again and the other version of what was missed.
 */

const app = document.getElementById("app")!;
const token = location.pathname.split("/").filter(Boolean)[1] ?? "";
const api: PortalApi = createApi(token);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const conn = (): ConnectionHint | null => (navigator as Navigator & { connection?: ConnectionHint }).connection ?? null;
const dataMode = (): DataMode => (localStorage.getItem("training:data") === "low" ? "low" : "normal");

let home: TrainingPortalHome | null = null;
let stopFilm: (() => void) | null = null;
/** The result screen's countdown back into the film; any new screen cancels it. */
let countdown: number | null = null;

function render(html: string): void {
  stopFilm?.();
  stopFilm = null;
  if (countdown !== null) window.clearInterval(countdown);
  countdown = null;
  app.innerHTML = `<header class="top"><span class="co">${esc(home?.carrier ?? "")}</span><span class="sig" id="sig" role="status"></span></header><main class="body">${html}</main>`;
  showSignal();
  window.scrollTo(0, 0);
}

function showSignal(): void {
  const el = document.getElementById("sig");
  if (!el) return;
  const waiting = api.pending();
  if (!navigator.onLine) {
    el.className = "sig off";
    el.textContent = "No signal · saved on phone";
  } else if (waiting) {
    el.className = "sig weak";
    el.textContent = "Sending saved work…";
  } else {
    el.className = "sig";
    el.textContent = dataMode() === "low" ? "Low data" : "";
  }
}

function problem(e: unknown): void {
  const msg = e instanceof LinkError ? e.message : "No signal right now. Your work is saved; open the link again when you have signal.";
  render(`<p class="lead" data-test="problem">${esc(msg)}</p>`);
}

const STATUS: Record<string, string> = { locked: "🔒 After the video before", watch: "▶ Start", rewatch: "↺ Watch a part again", quiz: "✎ Questions waiting", practice: "✎ Practice waiting", passed: "✓ Passed" };
/** A film half watched says where it picks up (D-TR20), so a driver coming back knows nothing was lost. */
const statusOf = (l: TrainingPortalHome["lessons"][number]) => (l.status === "watch" && (l.positionMs ?? 0) > 5000 ? `▶ Continue from ${clock(l.positionMs)}` : (STATUS[l.status] ?? ""));

async function showHome(): Promise<void> {
  try {
    // Work saved on the phone with no signal goes FIRST (D-TR20): the list and the film's resume point are the
    // server's, and before this they were read with that work still waiting — a driver who lost signal and
    // came back later started from where the server last heard, until the phone happened to go "online".
    await api.flushSpans().catch(() => undefined);
    home = await api.home();
  } catch (e) {
    return problem(e);
  }
  // Full screen is for the film and its questions; the list of videos is the page as it was.
  if (pageFull()) void document.exitFullscreen().catch(() => undefined);
  const h = home;
  const done = h.lessons.filter((l) => l.status === "passed").length;
  const pct = h.lessons.length ? Math.round((done / h.lessons.length) * 100) : 0;
  const minutes = Math.round(h.lessons.reduce((t, l) => t + l.durationMs, 0) / 60000);
  render(`
    <h1>${h.firstName ? `Hi ${esc(h.firstName)}` : "Your training videos"}</h1>
    <p class="lead">${esc(h.courseTitle)}: ${h.lessons.length} ${h.lessons.length === 1 ? "video" : "videos"}, about ${minutes} min. A short quiz follows each one.
      ${h.dueOn ? `<b>Finish by ${esc(h.dueOn)}.</b>` : ""} Only watch when you're parked.</p>
    <div class="bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
    <p class="small">${h.complete ? "<b>All done. Thank you.</b>" : `${done} of ${h.lessons.length} done`}</p>
    ${h.lessons
      .map(
        (l, i) => `<button class="lesson" data-v="${esc(l.versionId)}" ${l.status === "locked" ? "disabled" : ""}>
          <img src="${esc(l.posterUrl)}" alt="" width="92" height="52" loading="lazy">
          <span><span class="t">${i + 1}. ${esc(l.title)}</span><br><span class="m">${clock(l.durationMs)} · ${statusOf(l)}</span></span>
        </button>`,
      )
      .join("")}
    <label class="mode"><input type="checkbox" id="low" ${dataMode() === "low" ? "checked" : ""}> Low data: smaller videos for weak signal</label>`);
  app.querySelectorAll<HTMLButtonElement>(".lesson").forEach((b) => (b.onclick = () => void showFilm(b.dataset.v!)));
  const low = document.getElementById("low") as HTMLInputElement;
  low.onchange = () => {
    localStorage.setItem("training:data", low.checked ? "low" : "normal");
    showSignal();
  };
}

/**
 * The one video element of the visit (D-TR20). A phone lets a page start a film by itself only on an
 * element the driver has already started once by a tap (iOS Safari counts per element), so the page
 * keeps this one for the whole visit: the questions take its place on screen, and "Go on" puts it back
 * and carries on with no second tap. A new film is a new `src` on the same element.
 */
let player: HTMLVideoElement | null = null;
function playerFor(f: TrainingPortalFilm, url: string): HTMLVideoElement {
  if (!player) {
    player = document.createElement("video");
    player.id = "vid";
    player.playsInline = true;
    player.preload = "metadata";
    player.disablePictureInPicture = true;
    player.setAttribute("playsinline", "");
    player.setAttribute("controlslist", "nodownload noplaybackrate");
  }
  // A fresh signed URL every time (they live minutes): the same film keeps the same element, and the
  // element is what the phone remembers as started by the driver.
  if (player.getAttribute("src") !== url) player.src = url;
  player.poster = f.posterUrl;
  player.querySelectorAll("track").forEach((t) => t.remove());
  if (f.captionsUrl) player.insertAdjacentHTML("beforeend", `<track kind="captions" src="${esc(f.captionsUrl)}" srclang="en" label="English" default>`);
  return player;
}

/**
 * Full screen is the PAGE's, not the video element's (owner, 2026-11-30: "when questions are done and the
 * driver goes back to the video, it should be full screen again"). A video element in full screen leaves it
 * the moment the questions take its place, and a page may only go INTO full screen on a tap — the score's
 * countdown back into the film has none, and "Go on" is spent on a network round-trip first. So the page
 * itself goes full screen: the questions show in it, the film fills it again when it comes back
 * (`:root:fullscreen` in portal.css), and nothing has to be asked for twice.
 *
 * An iPhone cannot put a page in full screen, only a video in its own player, and that player would hide
 * the questions — so at a stop the page closes it and remembers (`backToNative`), and opens it again when
 * the film comes back. That needs a tap still fresh enough to count; when it isn't, the phone refuses
 * quietly and the film plays on in the page.
 */
type PhoneVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void; webkitExitFullscreen?: () => void; webkitDisplayingFullscreen?: boolean };
const root = document.documentElement;
const pageFull = () => document.fullscreenElement === root;
let backToNative = false;
function enterFull(v: PhoneVideo): void {
  const native = () => {
    try {
      v.webkitEnterFullscreen?.();
    } catch {
      /* no fresh tap: it plays on in the page */
    }
  };
  if (document.fullscreenEnabled && root.requestFullscreen) void root.requestFullscreen({ navigationUI: "hide" }).catch(native);
  else native();
}
const fsLabel = () => (pageFull() ? "Exit full screen" : "Full screen");
document.addEventListener("fullscreenchange", () => {
  const b = document.getElementById("fs");
  if (b) b.textContent = fsLabel();
});

/**
 * One film, played toward its next stop (SEGMENT-QUIZ D-TR13): at the end of each segment the film
 * pauses and that segment's questions are asked. The server decides where the stop is (`f.stop`) and
 * whether its questions are open (`f.status` "quiz"); the page only plays toward it.
 *
 * What counts as watching (§3.1): on screen, sound on, normal speed, nothing skipped. The film pauses
 * when the page is hidden and while it is muted; the server caps every span to the clock.
 *
 * D-TR20 (owner, 2026-11-28): the film starts by itself — on opening, after the questions, and for a part
 * to watch again — and the driver cannot move it back or forward. There is no scrub bar: Play/Pause, a
 * progress line that cannot be dragged, and Full screen. "Watch this part again" on the questions is the
 * one way back. A phone whose own full-screen player is dragged is put back where it was.
 */
async function showFilm(versionId: string, replayFrom?: number): Promise<void> {
  let f: TrainingPortalFilm;
  try {
    f = await api.film(versionId);
  } catch (e) {
    return problem(e);
  }
  // Open questions are asked at once — unless the driver chose to watch the part again first.
  if (f.status === "quiz" && replayFrom === undefined) return void showQuiz(f);
  if (f.status === "passed") return void showHome();
  // Every stop passed, the lesson's practice still to do (0678, §11.4).
  if (f.status === "practice") return void showPractice(f, practiceDeps);
  const chosen = pickHeight(f.renditions.map((r) => r.height), dataMode(), conn(), screenShortPx(screen.width, screen.height, window.devicePixelRatio));
  const r = f.renditions.find((x) => x.height === chosen) ?? f.renditions[0];
  if (!r) return problem(new LinkError("This video is not ready yet. Try again later.", "not_ready", 409));
  const stop = f.stop;
  const again = f.status === "rewatch" && stop !== null;
  render(`
    <h1>${esc(f.title)}</h1>
    ${again ? `<p class="note" data-test="rewatch-note">Watch “${esc(stop.title)}” again. Then you get new questions on what you missed.</p>` : ""}
    ${stop && !again ? `<p class="small" data-test="next-stop">The video stops after “${esc(stop.title)}” for 3 short questions.</p>` : ""}
    <div class="vwrap"><div id="vslot"></div><button class="tapplay" id="tapplay" data-test="tap-play" hidden>▶ Play</button></div>
    <div class="ctl">
      <button class="pp" id="pp" data-test="play-pause">Pause</button>
      <div class="track" aria-hidden="true"><i id="prog"></i></div>
      <span class="small" id="time" data-test="time"></span>
      <button class="pp" id="fs" data-test="full-screen">${fsLabel()}</button>
    </div>
    <p class="note" id="snd" data-test="sound-note" hidden>Turn the sound on: this video is spoken.</p>
    <p class="small">${r.height}p · ${megabytes(r.bytes)} for the whole video</p>
    <div id="stopnote" aria-live="polite"></div>
    <button class="big ghost" id="back">Back to my videos</button>`);

  const v = playerFor(f, r.url);
  document.getElementById("vslot")!.replaceWith(v);
  const off = new AbortController();
  const on = <K extends keyof HTMLVideoElementEventMap>(k: K, fn: (e: HTMLVideoElementEventMap[K]) => void) => v.addEventListener(k, fn, { signal: off.signal });
  const snd = document.getElementById("snd") as HTMLElement;
  const pp = document.getElementById("pp") as HTMLButtonElement;
  const tapPlay = document.getElementById("tapplay") as HTMLButtonElement;
  const prog = document.getElementById("prog") as HTMLElement;
  const time = document.getElementById("time") as HTMLElement;
  // Where it starts: a part to watch again from its start, else where the driver stopped, a moment early —
  // but not back into a part already passed (straight after "Go on" the position is that part's end).
  const floor = stop ? Math.min(stop.startMs, f.positionMs) : 0;
  const startAt = replayFrom ?? (again ? stop.startMs : resumeAt(f.positionMs, floor, f.durationMs));
  let spanStart: number | null = null;
  let lastOk = startAt;
  let asked: number | null = null;
  let atStop = false;

  /** Move the film — only the page does — and close the span at the old place first. */
  const jump = (ms: number) => {
    void flush(true);
    asked = ms;
    lastOk = ms;
    v.currentTime = ms / 1000;
  };
  /** Start it. A phone that will not start a film without a tap gets one big Play button, once. */
  const start = () => {
    if (soundOff()) return void checkSound();
    v.play().then(
      () => (tapPlay.hidden = true),
      () => (tapPlay.hidden = false),
    );
  };
  tapPlay.onclick = () => {
    tapPlay.hidden = true;
    start();
  };
  pp.onclick = () => (v.paused ? start() : v.pause());
  v.onclick = () => (v.paused ? start() : v.pause());
  (document.getElementById("fs") as HTMLButtonElement).onclick = () => (pageFull() ? void document.exitFullscreen().catch(() => undefined) : enterFull(v));
  const show = () => {
    const now = v.currentTime * 1000;
    prog.style.width = `${Math.min(100, (now / f.durationMs) * 100)}%`;
    time.textContent = `${clock(now)} / ${clock(f.durationMs)}`;
    pp.textContent = v.paused ? "▶ Play" : "Pause";
  };

  const begin = () => {
    jump(startAt);
    show();
    start();
    if (backToNative) {
      backToNative = false;
      enterFull(v);
    }
  };
  on("ratechange", () => (v.playbackRate = 1)); // a span reported is a span watched at 1×
  // Sound on (§3.1): a muted film does not count, so it does not play. (An iPhone's hardware volume
  // cannot be read by a page; the questions catch a phone turned all the way down.)
  const soundOff = () => v.muted || v.volume === 0;
  const checkSound = () => {
    snd.hidden = !soundOff();
    if (soundOff() && !v.paused) v.pause();
  };
  on("volumechange", checkSound);
  on("play", () => (checkSound(), show()));
  on("pause", () => (void flush(), show()));
  on("seeking", () => {
    const to = v.currentTime * 1000;
    if (seekIsOurs(to, asked)) {
      asked = null;
      return;
    }
    // Moved by the phone's own player, not by the page: back to where it was (D-TR20).
    asked = lastOk;
    v.currentTime = lastOk / 1000;
  });
  on("timeupdate", () => {
    const now = v.currentTime * 1000;
    if (!v.seeking && asked === null) {
      lastOk = now;
      if (spanStart === null && !v.paused) spanStart = now;
    }
    show();
    armStop();
  });
  /**
   * Pause exactly at the stop. `timeupdate` comes every ~250 ms, so it only sets a timer for the rest of
   * the way (untilStop); the timer checks the film's own clock again before it pauses.
   */
  let stopTimer: number | undefined;
  const armStop = () => {
    window.clearTimeout(stopTimer);
    if (!stop || atStop || v.paused || v.seeking) return;
    const wait = untilStop(v.currentTime * 1000, stop.endMs, v.playbackRate);
    if (wait === 0) return void atStopNow();
    stopTimer = window.setTimeout(armStop, Math.max(10, wait - 15));
  };
  on("play", armStop);
  on("pause", () => window.clearTimeout(stopTimer));
  on("ended", () => {
    if (stop && !atStop) atStopNow();
  });
  const atStopNow = () => {
    if (!stop || atStop) return;
    atStop = true;
    // The span reported ends where the film really stopped, not at the last `timeupdate` before it.
    if (!v.seeking && asked === null) lastOk = v.currentTime * 1000;
    v.pause();
    // An iPhone's own player would sit over the questions: close it, and open it again after them.
    const pv = v as PhoneVideo;
    if (pv.webkitDisplayingFullscreen) {
      backToNative = true;
      pv.webkitExitFullscreen?.();
    }
    void reachStop();
  };
  /**
   * Send what played since the last report (every 10 s, on pause, end and leaving). `cut` ends the span
   * here — before the page moves the film — instead of carrying it on from the same place.
   */
  const flush = (cut = false): Promise<string | null> | null => {
    if (spanStart === null) return null;
    const span = { versionId: f.versionId, fromMs: Math.round(spanStart), toMs: Math.round(lastOk), positionMs: Math.round(lastOk) };
    spanStart = cut || v.paused ? null : lastOk;
    if (span.toMs - span.fromMs < 500) return null;
    return api.progress(span).then((sent) => (showSignal(), sent));
  };
  /** The segment's end: the server decides whether its questions open (they need signal: it grades). */
  const reachStop = async () => {
    await flush();
    const box = document.getElementById("stopnote")!;
    const now = await api.film(f.versionId).catch(() => null);
    if (now?.status === "quiz") return void showQuiz(now);
    if (!now) {
      box.innerHTML = `<p class="note">The questions need signal. What you watched is saved.</p><button class="big" id="retry">Try again</button>`;
    } else {
      // The server did not count enough of this part (reports lost on weak signal): play it again.
      box.innerHTML = `<p class="note">Part of “${esc(stop!.title)}” didn't count. Play it again from its start.</p><button class="big" id="retry">Play it again</button>`;
    }
    (document.getElementById("retry") as HTMLButtonElement).onclick = () => void showFilm(f.versionId, stop?.startMs);
  };
  const timer = window.setInterval(() => void flush(), 10_000);
  on("ended", () => void flush());
  // On screen (§3.1): a hidden page does not count, so the film pauses with it — and what played is sent
  // with `keepalive`, so closing the tab or locking the phone does not lose the last seconds (D-TR20).
  const onHide = () => {
    if (document.visibilityState === "hidden") {
      v.pause();
      void flush();
    }
  };
  document.addEventListener("visibilitychange", onHide, { signal: off.signal });
  window.addEventListener("pagehide", () => void flush(), { signal: off.signal });
  stopFilm = () => {
    void flush();
    v.pause();
    window.clearInterval(timer);
    off.abort();
    v.onclick = null;
  };
  (document.getElementById("back") as HTMLButtonElement).onclick = () => void showHome();
  // The same element may already hold this film's metadata (back from the questions): start at once.
  // LAST, after everything `begin` reaches is defined: it was above `flush`, so on the way back from the
  // questions — the one time it runs at once rather than on `loadedmetadata` — `jump` hit `flush` before
  // its `const` was initialised, threw, and the film sat paused where the stop left it, neither moved to
  // the part that follows nor started (found 2026-11-30 by the e2e full-screen spec).
  if (v.readyState >= 1) begin();
  else on("loadedmetadata", begin);
}

/**
 * One stop's questions (D-TR14, D-TR15). All must be right to go on. A right answer shows why; a wrong
 * one shows nothing more, because the segment is watched again and the OTHER version of the question
 * asked. "Watch this part again" goes back to the segment before answering, and is not a miss.
 */
/** How long the score shows before the film carries on by itself (D-TR20). */
const RESULT_SECONDS = 4;

async function showQuiz(f: TrainingPortalFilm): Promise<void> {
  let q: TrainingPortalQuiz;
  try {
    q = await api.quiz(f.versionId);
  } catch (e) {
    return problem(e);
  }
  const fb: Record<string, TrainingAnswerFeedback | "saved"> = { ...q.answered };
  let i = q.questions.findIndex((x) => !fb[x.id]);
  if (i < 0) i = q.questions.length - 1;
  const total = q.questions.length;

  const ask = () => {
    const x = q.questions[i]!;
    render(`
      <p class="small" data-test="stop-title">Questions about “${esc(q.chapterTitle)}” · ${total === 1 ? "get it right to go on" : `all ${total} right to go on`}</p>
      <div class="dots" aria-hidden="true">${q.questions.map((_, k) => `<i class="${k <= i ? "on" : ""}"></i>`).join("")}</div>
      <p class="small">Question ${i + 1} of ${total}</p>
      <h2 class="q">${esc(x.prompt)}</h2>
      ${x.kind === "tap" ? `<div id="taps" data-test="tap-question"></div>` : x.choices.map((c) => `<button class="ans" data-c="${esc(c.id)}">${esc(c.text)}</button>`).join("")}
      <div id="fb" aria-live="polite"></div>
      <button class="big ghost" id="again" data-test="watch-again">Watch this part again</button>`);
    app.querySelectorAll<HTMLButtonElement>(".ans").forEach((b) => (b.onclick = () => void choose({ choiceId: b.dataset.c! })));
    // A tap question (0678): the driver taps each captured screen; the server grades where.
    if (x.kind === "tap") tapQuestion(document.getElementById("taps")!, (x.steps ?? []).map((st) => ({ img: st.imgUrl, w: st.w, h: st.h, ...(st.label ? { label: st.label } : {}) })), (taps) => void choose({ taps }));
    (document.getElementById("again") as HTMLButtonElement).onclick = () => void replay();
  };

  /** Back to the start of this segment; the open questions wait for when it ends again. */
  const replay = () => void showFilm(f.versionId, f.stop?.startMs ?? 0);

  const choose = async (given: { choiceId: string } | { taps: Array<{ x: number; y: number }> }) => {
    const x = q.questions[i]!;
    app.querySelectorAll<HTMLButtonElement>(".ans").forEach((b) => (b.disabled = true));
    (document.getElementById("again") as HTMLButtonElement).hidden = true;
    let out;
    try {
      out = await api.answer(q.attemptId, x.id, given);
    } catch (e) {
      return problem(e);
    }
    const box = document.getElementById("fb")!;
    if (!out) {
      fb[x.id] = "saved";
      box.innerHTML = `<p class="note">No signal. Your answer is saved on this phone and will be checked when signal is back.</p>`;
    } else {
      fb[x.id] = out.feedback;
      const mine = "choiceId" in given ? app.querySelector<HTMLButtonElement>(`.ans[data-c="${CSS.escape(given.choiceId)}"]`) : null;
      mine?.classList.add(out.feedback.right ? "right" : "wrong");
      box.innerHTML = out.feedback.right
        ? `<div class="why" data-test="why"><b>✓ Right.</b> ${esc(out.feedback.why ?? "")}</div>`
        : `<div class="why" data-test="why"><b>✗ Not quite.</b> This is in the part you're about to watch again.</div>`;
      if (out.result) return void box.insertAdjacentHTML("beforeend", `<button class="big" id="next">See how you did</button>`), next(() => result(out.result!));
    }
    showSignal();
    const last = i === total - 1;
    box.insertAdjacentHTML("beforeend", `<button class="big" id="next">${last ? "Send my answers" : "Next question"}</button>`);
    next(() => (last ? void finish() : (i++, ask())));
  };

  const next = (fn: () => void) => ((document.getElementById("next") as HTMLButtonElement).onclick = fn);

  const finish = async () => {
    const sent = await api.flushAnswers();
    const final = sent.map((s) => s.result.result).find(Boolean);
    if (final) return result(final);
    render(`<p class="lead">Your answers are saved on this phone. They will be checked as soon as you have signal; open this link again then.</p><button class="big ghost" id="back">Back to my videos</button>`);
    (document.getElementById("back") as HTMLButtonElement).onclick = () => void showHome();
  };

  const result = (r: { correct: number; total: number; passed: boolean }) => {
    const missed = r.total - r.correct;
    render(`
      <p class="score ${r.passed ? "pass" : "fail"}" data-test="score">${r.correct} / ${r.total}</p>
      <p class="verdict">${r.passed ? "All right." : "Not yet."}</p>
      ${
        r.passed
          ? `<p class="lead" style="text-align:center">On with the video.</p>`
          : `<p class="note" data-test="rewatch-plan">Watch “${esc(q.chapterTitle)}” again. Then you get ${missed === 1 ? "a new question" : `${missed} new questions`} on what you missed.</p>`
      }
      <button class="big" id="cont" data-test="continue">${r.passed ? "Go on" : "Watch it again"}</button>`);
    // Back into the film by itself after a few seconds, pass or miss (D-TR20); the button goes at once.
    const cont = document.getElementById("cont") as HTMLButtonElement;
    const label = cont.textContent ?? "";
    const go = () => void showFilm(f.versionId);
    let left = RESULT_SECONDS;
    cont.textContent = `${label} (${left})`;
    cont.onclick = go;
    countdown = window.setInterval(() => {
      left -= 1;
      if (left <= 0) return go();
      cont.textContent = `${label} (${left})`;
    }, 1000);
  };

  ask();
}

const practiceDeps: PracticeDeps = { api, render, esc, problem, home: () => void showHome(), film: (id) => void showFilm(id), showSignal };

window.addEventListener("online", () => {
  void api.flushSpans().then(showSignal);
});
window.addEventListener("offline", showSignal);

void showHome();
