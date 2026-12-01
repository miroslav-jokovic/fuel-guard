import type { TrainingPortalFilm, TrainingPortalPractice } from "@silvicom/shared";
import type { SimGraph, SimInput, SimTask } from "@silvicom/shared/sim";
import type { PortalApi } from "./api";
import { practice, prefetch } from "./tapScreens";

/**
 * The lesson's practice step on the driver's page (0678, SAMSARA-DRIVER-APP-TRAINING-PLAN §11.4,
 * D-ST11–D-ST13): the task to do, the working replica, and the server's verdict. The phone stops at a
 * critical error at once, but only the server's replay of the log decides pass or fail.
 *
 * "Start over" (D-ST13, the only help) clears the log of the SAME run and sends the empty log: a run is
 * failed only by a critical error, and none has happened while the replica is still open, so starting
 * over hides nothing from the server.
 */

export interface PracticeDeps {
  api: PortalApi;
  render: (html: string) => void;
  esc: (s: string) => string;
  problem: (e: unknown) => void;
  home: () => void;
  film: (versionId: string) => void;
  showSignal: () => void;
}

export async function showPractice(f: TrainingPortalFilm, d: PracticeDeps): Promise<void> {
  let p: TrainingPortalPractice;
  try {
    p = await d.api.practice(f.versionId);
  } catch (e) {
    return d.problem(e);
  }
  const graph = p.graph as SimGraph;
  const task = p.task as SimTask;
  prefetch(graph);
  // What the phone saved but could not send yet wins over the server's copy: it is newer.
  let log: SimInput[] = d.api.savedPracticeLog(p.runId)?.inputs ?? (p.inputs as SimInput[]);
  let finished = false;

  d.render(`
    <p class="small" data-test="practice-kicker">Practice · ${d.esc(p.title)}</p>
    <div class="task" data-test="task">${d.esc(p.task.text)}</div>
    <p class="small">Do it on the screen below, the way you would in the app. Nothing you tap here changes your real logs.</p>
    <div id="replica" data-test="replica"></div>
    <div id="pfb" aria-live="polite"></div>
    <div class="row"><button class="big ghost" id="pback" data-test="practice-back">← Back</button><button class="big ghost" id="pdone" data-test="practice-done">I'm done</button></div>
    <button class="big ghost" id="restart" data-test="practice-restart">Start over</button>`);
  const box = document.getElementById("pfb")!;
  const host = document.getElementById("replica")!;

  const verdict = (passed: boolean, reason: string | null) => {
    d.render(`
      <p class="score ${passed ? "pass" : "fail"}" data-test="practice-verdict">${passed ? "✓ Done" : "Not yet"}</p>
      ${
        passed
          ? `<p class="lead" style="text-align:center">You did it the way it is done in the app.</p>`
          : `<p class="note" data-test="practice-reason">${d.esc(reason ?? "")}</p><p class="small">Watch the video again if you need to, then try a new task.</p>`
      }
      <button class="big" id="pnext" data-test="practice-next">${passed ? "Back to my videos" : "Try a new task"}</button>`);
    (document.getElementById("pnext") as HTMLButtonElement).onclick = () => (passed ? d.home() : d.film(f.versionId));
  };

  const send = async (finish: boolean) => {
    if (finished) return;
    let out;
    try {
      out = await d.api.practiceLog(p.runId, log, finish);
    } catch (e) {
      return d.problem(e);
    }
    d.showSignal();
    if (out === null) {
      if (finish) box.innerHTML = `<p class="note">No signal. Your practice is saved on this phone; open this link again when you have signal.</p>`;
      return;
    }
    if (out.outcome === "open") return;
    finished = true;
    verdict(out.outcome === "passed", out.reason);
  };

  const start = (from: SimInput[]) => {
    log = from;
    box.innerHTML = "";
    return practice(host, graph, task, from, {
      onInput: (next) => {
        log = next;
        void send(false);
      },
      // The phone saw the end; the server confirms it from its own replay before anything shows as passed.
      onEnd: () => {
        box.innerHTML = `<p class="note">Checking…</p>`;
        void send(true);
      },
    });
  };
  let replica = start(log);

  (document.getElementById("pback") as HTMLButtonElement).onclick = () => replica.back();
  (document.getElementById("pdone") as HTMLButtonElement).onclick = () => void send(true);
  (document.getElementById("restart") as HTMLButtonElement).onclick = () => {
    replica = start([]);
    void send(false);
  };
}
