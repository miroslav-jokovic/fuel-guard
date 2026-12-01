/**
 * The tap engine (SAMSARA-DRIVER-APP-TRAINING-PLAN §11.1): one model for a TAP QUESTION ("tap where you
 * add your truck") and a PRACTICE (finish a task on a working replica of an app). Pure — no DOM, clock or
 * randomness — so the driver's page runs it to draw the next screen, and the API runs the SAME function
 * over the submitted tap log to decide pass or fail. The page never reports its own pass (§11.1).
 *
 * Coordinates are the captured screen's own pixels (the tablet's, e.g. 800 × 1226). A box is
 * [x1, y1, x2, y2]. Every element came from the app's UI dump at capture time; none is drawn by hand.
 */

/** A value the replica remembers: the chosen truck, a typed Shipping ID, the lock switch… */
export type SimValue = string | number | boolean | null;
export type SimVars = Record<string, SimValue>;
export type Box = [number, number, number, number];

/**
 * Smallest tap target, in screen pixels. The tablet is 213 dpi, so 64 px is 48 dp — the platform minimum
 * a finger is designed for. A tap on a target drawn smaller than that still counts when it lands in the
 * padded area, as it would on the device.
 */
export const MIN_TARGET_PX = 64;

export interface SimElement {
  /** The app's own element id (resource-id), so a re-capture can be diffed element by element. */
  id: string;
  box: Box;
  /** What a screen reader says: the element's label or text from the dump. */
  label?: string;
  /** Tapping it moves to this screen. */
  go?: string;
  /** Tapping it sets these values. */
  set?: SimVars;
  /** Tapping it opens typing into this field; `on` maps a typed value to a screen (a search that finds 683). */
  input?: { field: string; on?: Record<string, string> };
  /** Tapping it is always a critical error, with this reason (e.g. claiming another driver's drive time). */
  critical?: string;
}

/** A screen, possibly drawn differently by state (home with a truck on it, or with none). */
export interface SimScreen {
  img: string;
  w: number;
  h: number;
  els: SimElement[];
  /** The first variant whose `when` all match the vars replaces img/els. */
  variants?: Array<{ when: SimVars; img: string; els?: SimElement[] }>;
}

export interface SimGraph {
  start: string;
  screens: Record<string, SimScreen>;
}

/** A rule a task forbids: reaching this state is a critical error. `not` = any value except it. */
export interface SimForbid {
  key: string;
  equals?: SimValue;
  not?: SimValue;
  reason: string;
}

/** One version of a practice's task. A practice has two or more, so a retry is a different task (D-TR15). */
export interface SimTask {
  /** What the driver reads: "You're taking truck 683 today. Put it on Samsara." */
  text: string;
  /** Values the replica starts with (a trailer already on, say). */
  start?: SimVars;
  /** Done when every one of these holds. */
  goal: SimVars;
  forbid?: SimForbid[];
}

export interface SimState {
  screen: string;
  vars: SimVars;
  /** The field being typed into, if any. */
  typing: string | null;
}

/** One thing the driver did. `s` is the screen it was done on, so a late or replayed event is caught. */
export type SimInput =
  | { kind: "tap"; s: string; x: number; y: number }
  | { kind: "type"; s: string; field: string; text: string }
  | { kind: "back"; s: string };

export type SimEvent =
  | { kind: "none" } // a dead spot, as on the device
  | { kind: "stale" } // done on a screen that is no longer showing: ignored
  | { kind: "move"; to: string }
  | { kind: "typing"; field: string }
  | { kind: "critical"; reason: string; element?: string }
  | { kind: "goal" };

/** The screen as it is drawn now, after variants. */
export function screenOf(graph: SimGraph, state: Pick<SimState, "screen" | "vars">): SimScreen {
  const s = graph.screens[state.screen];
  if (!s) throw new Error(`no screen ${state.screen}`);
  const v = s.variants?.find((x) => matches(state.vars, x.when));
  return v ? { ...s, img: v.img, els: v.els ?? s.els } : s;
}

const matches = (vars: SimVars, want: SimVars): boolean => Object.entries(want).every(([k, v]) => (vars[k] ?? null) === v);

/** A box grown to at least MIN_TARGET_PX each way, about its centre. */
export function padded(b: Box, min = MIN_TARGET_PX): Box {
  const [x1, y1, x2, y2] = b;
  const gx = Math.max(0, (min - (x2 - x1)) / 2);
  const gy = Math.max(0, (min - (y2 - y1)) / 2);
  return [x1 - gx, y1 - gy, x2 + gx, y2 + gy];
}

const inside = (b: Box, x: number, y: number) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
const area = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);

/**
 * The element a tap lands on. A tap exactly inside an element beats padding; among several, the
 * smallest wins (a row contains its label, a sheet contains its buttons — the innermost is what the
 * device would act on).
 */
export function hit(els: readonly SimElement[], x: number, y: number): SimElement | null {
  const exact = els.filter((e) => inside(e.box, x, y));
  const pool = exact.length ? exact : els.filter((e) => inside(padded(e.box), x, y));
  return pool.length ? pool.reduce((a, b) => (area(b.box) < area(a.box) ? b : a)) : null;
}

export function initialState(graph: SimGraph, task: SimTask): SimState {
  return { screen: graph.start, vars: { ...(task.start ?? {}) }, typing: null };
}

function judge(task: SimTask, next: SimState, element?: string): SimEvent | null {
  for (const f of task.forbid ?? []) {
    const v = next.vars[f.key] ?? null;
    if (v === null) continue; // nothing chosen yet is never an error
    if ((f.equals !== undefined && v === f.equals) || (f.not !== undefined && v !== f.not)) {
      return { kind: "critical", reason: f.reason, ...(element ? { element } : {}) };
    }
  }
  return matches(next.vars, task.goal) ? { kind: "goal" } : null;
}

/** One input → the next state and what happened. */
export function step(graph: SimGraph, task: SimTask, state: SimState, input: SimInput): { state: SimState; event: SimEvent } {
  if (input.s !== state.screen) return { state, event: { kind: "stale" } };
  const scr = screenOf(graph, state);

  if (input.kind === "type") {
    const el = scr.els.find((e) => e.input?.field === input.field);
    if (!el?.input || state.typing !== input.field) return { state, event: { kind: "none" } };
    const text = input.text.trim().slice(0, 64);
    const to = el.input.on?.[text];
    const next: SimState = { screen: to ?? state.screen, vars: { ...state.vars, [input.field]: text }, typing: to ? null : input.field };
    return { state: next, event: judge(task, next, el.id) ?? (to ? { kind: "move", to } : { kind: "none" }) };
  }

  if (input.kind === "back") {
    const back = scr.els.find((e) => e.id === "__back");
    if (!back?.go) return { state, event: { kind: "none" } };
    const next = { ...state, screen: back.go, typing: null };
    return { state: next, event: { kind: "move", to: back.go } };
  }

  const el = hit(scr.els, input.x, input.y);
  if (!el) return { state: { ...state, typing: null }, event: { kind: "none" } };
  if (el.critical) return { state, event: { kind: "critical", reason: el.critical, element: el.id } };
  if (el.input) return { state: { ...state, typing: el.input.field }, event: { kind: "typing", field: el.input.field } };
  const next: SimState = { screen: el.go ?? state.screen, vars: el.set ? { ...state.vars, ...el.set } : state.vars, typing: null };
  const verdict = judge(task, next, el.id);
  if (verdict) return { state: next, event: verdict };
  return { state: next, event: el.go ? { kind: "move", to: el.go } : { kind: "none" } };
}

export type ReplayOutcome =
  | { outcome: "passed"; inputs: number }
  | { outcome: "failed"; reason: string; element?: string; at: number }
  | { outcome: "open"; state: SimState };

/** Most inputs a run may hold (the table's cap is 500); more than this is not a driver. */
export const MAX_INPUTS = 400;

/**
 * Run a whole tap log from the start — what the API does on submit. The first critical error or the
 * goal ends the run; anything after it is ignored. A log that reaches neither is still open.
 */
export function replay(graph: SimGraph, task: SimTask, inputs: readonly SimInput[]): ReplayOutcome {
  let state = initialState(graph, task);
  const n = Math.min(inputs.length, MAX_INPUTS);
  for (let i = 0; i < n; i++) {
    const r = step(graph, task, state, inputs[i]!);
    state = r.state;
    if (r.event.kind === "critical") return { outcome: "failed", reason: r.event.reason, ...(r.event.element ? { element: r.event.element } : {}), at: i };
    if (r.event.kind === "goal") return { outcome: "passed", inputs: i + 1 };
  }
  return { outcome: "open", state };
}

// ── tap questions ──────────────────────────────────────────────────────────────────────────────

/** One step of a tap question: a captured screen and the element that is the right tap. */
export interface TapStep {
  img: string;
  w: number;
  h: number;
  target: Box;
  /** The element's label, for a screen reader and for the office's review. */
  label?: string;
}

export interface TapPoint {
  x: number;
  y: number;
}

/**
 * Is a tap question answered right? One tap per step, in order; each must land on its step's target
 * (padded to MIN_TARGET_PX). The first miss ends it — a driver who missed step 1 never saw step 2.
 */
export function tapAnswerRight(steps: readonly TapStep[], taps: readonly TapPoint[]): boolean {
  if (taps.length !== steps.length) return false;
  return steps.every((s, i) => {
    const t = taps[i]!;
    return inside(padded(s.target), t.x, t.y);
  });
}

// ── checking a graph before it is stored ───────────────────────────────────────────────────────

/** Every problem that would make a practice unplayable or ungradable; empty means it can be stored. */
export function graphProblems(graph: SimGraph, tasks: readonly SimTask[]): string[] {
  const out: string[] = [];
  const names = Object.keys(graph.screens);
  if (!graph.screens[graph.start]) out.push(`start screen "${graph.start}" does not exist`);
  const reach = new Set<string>();
  const walk = (k: string) => {
    if (reach.has(k) || !graph.screens[k]) return;
    reach.add(k);
    const s = graph.screens[k]!;
    for (const e of [...s.els, ...(s.variants ?? []).flatMap((v) => v.els ?? [])]) {
      if (e.go) walk(e.go);
      for (const to of Object.values(e.input?.on ?? {})) walk(to);
    }
  };
  walk(graph.start);
  for (const k of names) {
    const s = graph.screens[k]!;
    if (!reach.has(k)) out.push(`screen "${k}" cannot be reached from the start`);
    if (!(s.w > 0 && s.h > 0)) out.push(`screen "${k}" has no size`);
    for (const e of [...s.els, ...(s.variants ?? []).flatMap((v) => v.els ?? [])]) {
      const [x1, y1, x2, y2] = e.box;
      if (!(x2 > x1 && y2 > y1)) out.push(`${k}/${e.id}: empty box`);
      if (x1 < 0 || y1 < 0 || x2 > s.w || y2 > s.h) out.push(`${k}/${e.id}: box outside the screen`);
      if (e.go && !graph.screens[e.go]) out.push(`${k}/${e.id}: goes to missing screen "${e.go}"`);
      for (const to of Object.values(e.input?.on ?? {})) if (!graph.screens[to]) out.push(`${k}/${e.id}: search goes to missing screen "${to}"`);
    }
  }
  if (tasks.length < 2) out.push("a practice needs at least 2 task versions, so a retry is a different task (D-TR15)");
  tasks.forEach((t, i) => {
    if (!Object.keys(t.goal).length) out.push(`task ${i + 1} has no goal`);
    if (matches(t.start ?? {}, t.goal)) out.push(`task ${i + 1} is done before it starts`);
  });
  return out;
}
