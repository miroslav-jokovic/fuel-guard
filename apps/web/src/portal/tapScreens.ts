import { initialState, screenOf, step, type SimGraph, type SimInput, type SimState, type SimTask } from "@silvicom/shared/sim";

/**
 * Captured app screens the driver taps (0678, SAMSARA-DRIVER-APP-TRAINING-PLAN §11.4): one screen of a
 * tap question, or the practice replica. Plain DOM — this page has no framework (D-TR12) — and the ONE
 * engine import is `@silvicom/shared/sim`, which has no imports of its own, so the page stays small.
 *
 * A tap is turned into the screen's own pixels (the tablet's capture size), which is what the server
 * grades: the phone's size never changes the answer.
 */

export interface ShotOpts {
  img: string;
  w: number;
  h: number;
  label?: string;
}

/** One captured screen in a frame that reports taps in screen pixels; `dot` marks where the finger landed. */
export function shot(host: HTMLElement, s: ShotOpts, onTap: (x: number, y: number) => void): { dot: (x: number, y: number) => void; frame: HTMLElement } {
  const frame = document.createElement("div");
  frame.className = "shot";
  frame.style.aspectRatio = `${s.w} / ${s.h}`;
  const img = document.createElement("img");
  img.src = s.img;
  img.alt = s.label ? `App screen: ${s.label}` : "App screen";
  img.draggable = false;
  frame.append(img);
  frame.addEventListener("click", (e) => {
    const r = frame.getBoundingClientRect();
    const x = Math.round(((e.clientX - r.left) / r.width) * s.w);
    const y = Math.round(((e.clientY - r.top) / r.height) * s.h);
    onTap(Math.max(0, Math.min(s.w, x)), Math.max(0, Math.min(s.h, y)));
  });
  host.replaceChildren(frame);
  const dot = (x: number, y: number) => {
    const d = document.createElement("span");
    d.className = "dot";
    d.style.left = `${(x / s.w) * 100}%`;
    d.style.top = `${(y / s.h) * 100}%`;
    frame.append(d);
  };
  return { dot, frame };
}

/** Fetch every screen of a practice while the driver reads the task, so taps never wait on signal (D-TR4). */
export function prefetch(graph: SimGraph): void {
  for (const s of Object.values(graph.screens)) for (const src of [s.img, ...(s.variants ?? []).map((v) => v.img)]) new Image().src = src;
}

export interface PracticeHandlers {
  /** Called after every input with the whole log, so it can be saved and sent. */
  onInput: (log: SimInput[]) => void;
  /** The engine reached the goal or a critical error on the phone; the server's replay has the last word. */
  onEnd: (kind: "goal" | "critical", reason?: string) => void;
}

/**
 * The working replica: draws the screen the state is on, turns taps into engine inputs, opens the phone's
 * own keyboard over a field. Resumes from a saved log by replaying it (the same rule the server uses).
 */
export function practice(host: HTMLElement, graph: SimGraph, task: SimTask, saved: SimInput[], h: PracticeHandlers): { back: () => void } {
  let state: SimState = initialState(graph, task);
  const log: SimInput[] = [];
  let ended: { kind: "goal" | "critical"; reason?: string } | null = null;

  const apply = (input: SimInput, draw = true): void => {
    if (ended) return;
    const r = step(graph, task, state, input);
    if (r.event.kind === "stale") return;
    state = r.state;
    log.push(input);
    if (draw) h.onInput([...log]);
    if (r.event.kind === "goal" || r.event.kind === "critical") {
      ended = { kind: r.event.kind, ...(r.event.kind === "critical" ? { reason: r.event.reason } : {}) };
      if (draw) h.onEnd(ended.kind, ended.reason);
      return;
    }
    if (draw) paint();
  };

  const paint = (): void => {
    const scr = screenOf(graph, state);
    const s = shot(host, { img: scr.img, w: scr.w, h: scr.h }, (x, y) => {
      s.dot(x, y);
      apply({ kind: "tap", s: state.screen, x, y });
      if (state.typing) openKeyboard();
    });
    // A screen reader names every element the app had, from the capture's own labels.
    s.frame.setAttribute("aria-label", scr.els.map((e) => e.label).filter(Boolean).join(", ") || "App screen");
  };

  const openKeyboard = (): void => {
    const scr = screenOf(graph, state);
    const el = scr.els.find((e) => e.input?.field === state.typing);
    if (!el) return;
    const frame = host.querySelector<HTMLElement>(".shot");
    if (!frame) return;
    const inp = document.createElement("input");
    inp.className = "field";
    inp.setAttribute("aria-label", el.label ?? "Type here");
    inp.autocomplete = "off";
    const [x1, y1, x2, y2] = el.box;
    Object.assign(inp.style, { left: `${(x1 / scr.w) * 100}%`, top: `${(y1 / scr.h) * 100}%`, width: `${((x2 - x1) / scr.w) * 100}%`, height: `${((y2 - y1) / scr.h) * 100}%` });
    inp.addEventListener("click", (e) => e.stopPropagation());
    const field = state.typing!;
    const send = () => apply({ kind: "type", s: state.screen, field, text: inp.value });
    inp.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), send()));
    // A search answers as the driver types, as the app's does: the engine moves on when the text matches.
    inp.addEventListener("input", () => {
      if (el.input?.on?.[inp.value.trim()]) send();
    });
    frame.append(inp);
    inp.focus();
  };

  for (const input of saved) apply(input, false);
  const done = ended as { kind: "goal" | "critical"; reason?: string } | null;
  if (done) h.onEnd(done.kind, done.reason);
  else paint();
  return { back: () => apply({ kind: "back", s: state.screen }) };
}

/**
 * A tap question's screens, one after another: one tap each, then `onDone` with every tap. Nothing says
 * right or wrong on the phone — it has no right areas; the server grades (§11.1).
 */
export function tapQuestion(host: HTMLElement, steps: ReadonlyArray<ShotOpts>, onDone: (taps: Array<{ x: number; y: number }>) => void): void {
  const taps: Array<{ x: number; y: number }> = [];
  const next = (k: number) => {
    const st = steps[k]!;
    const counter = steps.length > 1 ? `<p class="small" data-test="tap-step">Screen ${k + 1} of ${steps.length}</p>` : "";
    host.innerHTML = `${counter}<div class="shotslot"></div>`;
    let taken = false;
    const s = shot(host.querySelector<HTMLElement>(".shotslot")!, st, (x, y) => {
      if (taken) return;
      taken = true;
      s.dot(x, y);
      taps.push({ x, y });
      // A moment to see where the finger landed, then the next screen.
      window.setTimeout(() => (k + 1 < steps.length ? next(k + 1) : onDone(taps)), 350);
    });
  };
  next(0);
}
