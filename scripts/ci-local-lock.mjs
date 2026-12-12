/**
 * ci:local's machine-wide slots: how many full runs one Mac takes at once, whoever starts them.
 *
 * WHY (CI-FEEDBACK-LOOP-V2-PLAN.md D-CIF8, 2026-12-11). The owner's MacBook (24 GB) froze hard enough
 * to need a forced restart with five build-board lanes working: each lane decides for itself when to
 * run `ci:local`, so two or three full runs started within minutes of each other, each with an api
 * typecheck (~4–6 GB heap), vitest workers on every core and a Chromium. The 2026-12-09 OOM kill of
 * the api typecheck was the same overload, one step earlier. Asking chats to take turns does not
 * work (the 2026-11-12 ON DECK turns cost ~2 hours, memory `parallel-chats-take-turns-on-ci`), so the
 * machine enforces it: a run that finds every slot taken WAITS, and says who holds it.
 *
 * The protocol, and why each part:
 *   - A slot is a directory, `<lock dir>/slot-<n>`, taken with `mkdir` — atomic on every POSIX file
 *     system, so two runs can never both take one. Default lock dir `~/.silvicom-ci/locks`: in the home
 *     folder, not the repository, because every worktree and chat on a machine must see the same slots.
 *   - The holder is a PROCESS, written to `slot-<n>/owner`: pid, the pid's start time, the time taken,
 *     a label (machine, branch, commit). A slot is held exactly while that process lives — no timeout to
 *     tune and nothing left behind by a crash, a forced restart or a killed chat. The start time guards
 *     against a recycled pid: a new process that got the old number has a different start time.
 *   - A stale slot is cleared only under a per-slot `.reclaim` directory (itself taken with `mkdir`).
 *     Without it, two waiters that both saw the same stale slot could race: one clears it, a third run
 *     takes it fresh, and the second waiter then clears the LIVE slot.
 *   - It is written ONCE, in shell, and every entry point runs that text: a plain `ci:local` re-executes
 *     itself through it, and each `--remote` half (this Mac's clean worktree and the other machine's
 *     clone) runs it BEFORE its `git checkout`. Two implementations of one lock would drift; and a lock
 *     taken after the checkout would leave the 2026-12-09 race (PR 3238: a second chat re-checked-out the
 *     shared clean copy mid-run) in place.
 *   - The shell then `exec`s node, which keeps the pid, so the holder recorded before the checkout is the
 *     run itself; node removes its slot on exit (releaseSlotOnExit) and a dead one is reclaimed anyway.
 *
 * Settings (environment; the other machine reads its own, from its login shell):
 *   CI_LOCAL_SLOTS     full runs this machine takes at once (default 1; the 96 GB Studio can take 2)
 *   CI_LOCAL_WAIT_MAX  seconds to wait for a slot before giving up with exit 5 (default 7200)
 *   CI_LOCAL_LOCK_DIR  where the slots live (default ~/.silvicom-ci/locks; the self-test uses a temp dir)
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Exit code of a run that waited CI_LOCAL_WAIT_MAX seconds and never got a slot. */
export const EXIT_NO_SLOT = 5;

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Shell text that waits for a slot, then leaves `CI_LOCAL_SLOT` (the slot's directory) and
 * `CI_LOCAL_SLOT_N` (its number) exported. POSIX sh: it runs under bash here and under the other
 * machine's login shell (zsh on a Mac), so `command` keeps an interactive alias (`rm -i`) out of it, and
 * it never globs: zsh aborts on a pattern that matches nothing.
 * The caller must `exec` the run next, so the pid written here stays the holder.
 */
export function lockScript({ label }) {
  return `CI_LOCAL_LOCK_DIR="\${CI_LOCAL_LOCK_DIR:-$HOME/.silvicom-ci/locks}"
command mkdir -p "$CI_LOCAL_LOCK_DIR" || exit ${EXIT_NO_SLOT}
_slots="\${CI_LOCAL_SLOTS:-1}"; _max="\${CI_LOCAL_WAIT_MAX:-7200}"; _poll="\${CI_LOCAL_POLL:-5}"
_label=${q(label)}; _me=$$; _mine="$(ps -o lstart= -p $$)"; _waited=0; _said=-60; CI_LOCAL_SLOT=
_alive() { [ -n "$1" ] && [ "$(ps -o lstart= -p "$1" 2>/dev/null)" = "$2" ]; }
while :; do
  _n=1
  while [ "$_n" -le "$_slots" ]; do
    _s="$CI_LOCAL_LOCK_DIR/slot-$_n"
    if command mkdir "$_s" 2>/dev/null; then
      printf '%s\\n%s\\n%s\\n%s\\n' "$_me" "$_mine" "$(date +%s)" "$_label" > "$_s/owner"
      CI_LOCAL_SLOT="$_s"; CI_LOCAL_SLOT_N=$_n; break 2
    fi
    _p=; _st=; { IFS= read -r _p; IFS= read -r _st; } 2>/dev/null < "$_s/owner"
    _stale=
    if [ -n "$_p" ]; then _alive "$_p" "$_st" || _stale=1
    elif [ -z "$(find "$_s" -maxdepth 0 -mmin -1 2>/dev/null)" ]; then _stale=1; fi
    if [ -n "$_stale" ]; then
      [ -n "$(find "$_s.reclaim" -maxdepth 0 -mmin +1 2>/dev/null)" ] && command rmdir "$_s.reclaim" 2>/dev/null
      if command mkdir "$_s.reclaim" 2>/dev/null; then
        _p=; _st=; { IFS= read -r _p; IFS= read -r _st; } 2>/dev/null < "$_s/owner"
        if [ -n "$_p" ] && ! _alive "$_p" "$_st"; then command rm -rf "$_s"
        elif [ -z "$_p" ] && [ -z "$(find "$_s" -maxdepth 0 -mmin -1 2>/dev/null)" ]; then command rm -rf "$_s"; fi
        command rmdir "$_s.reclaim" 2>/dev/null
        continue
      fi
    fi
    _n=$((_n + 1))
  done
  if [ "$_waited" -ge "$_max" ]; then
    echo "ci:local: no slot on $(hostname -s) after \${_waited}s — every one of $_slots is held. Gave up (exit ${EXIT_NO_SLOT})."
    exit ${EXIT_NO_SLOT}
  fi
  if [ $((_waited - _said)) -ge 60 ]; then
    _who=; _i=1
    while [ "$_i" -le "$_slots" ]; do
      _o="$CI_LOCAL_LOCK_DIR/slot-$_i/owner"; _t="$(sed -n 3p "$_o" 2>/dev/null)"
      [ -n "$_t" ] && _who="$_who $(sed -n 4p "$_o") (for $(( $(date +%s) - _t ))s);"
      _i=$((_i + 1))
    done
    echo "ci:local: waiting for a slot on $(hostname -s) ($_slots at once), \${_waited}s so far. Held by:\${_who:- (starting)}"
    _said=$_waited
  fi
  sleep "$_poll"; _waited=$((_waited + _poll))
done
[ "$_waited" -gt 0 ] && echo "ci:local: got slot $CI_LOCAL_SLOT_N on $(hostname -s) after \${_waited}s."
export CI_LOCAL_SLOT CI_LOCAL_SLOT_N`;
}

/**
 * In the run that holds a slot (its pid is the one the shell wrote), remove the slot on exit, and turn
 * the signals a person or a chat sends into an exit so that happens. A slot left by SIGKILL or a
 * crash is still freed: its process is gone, and the next run reclaims it.
 */
export function releaseSlotOnExit() {
  const slot = process.env.CI_LOCAL_SLOT;
  if (!slot) return;
  process.on("exit", () => {
    try {
      const [pid] = readFileSync(join(slot, "owner"), "utf8").split("\n");
      if (Number(pid) === process.pid) rmSync(slot, { recursive: true, force: true });
    } catch {
      // already gone, or not ours: nothing to release
    }
  });
  for (const [sig, n] of [["SIGINT", 2], ["SIGTERM", 15], ["SIGHUP", 1]]) process.on(sig, () => process.exit(128 + n));
}

/**
 * A plain `ci:local` that does not hold a slot yet: run this same command again behind the lock and
 * hand back its exit code. The re-run inherits CI_LOCAL_SLOT, so it does not wait twice.
 */
export function rerunHoldingSlot({ root, label, args }) {
  const script = `${lockScript({ label })}\nexec ${q(process.execPath)} scripts/ci-local.mjs ${args.map(q).join(" ")}`;
  const child = spawn("bash", ["-c", script], { cwd: root, stdio: "inherit" });
  const forward = (sig) => () => child.kill(sig);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, forward(sig));
  return new Promise((resolve) => {
    child.on("close", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    child.on("error", () => resolve(2));
  });
}

/**
 * The lock against real processes in a throwaway lock dir, under every POSIX shell this machine has
 * (bash always; sh and zsh when present — zsh is the other Mac's login shell). Run from ci-local.mjs's
 * --self-test, so CI's gates job runs it on Linux and a Mac runs it on macOS.
 */
export async function lockSelfTest() {
  const bad = [];
  const shells = ["bash", "sh", "zsh"].filter((s) => {
    try {
      execFileSync("sh", ["-c", `command -v ${s}`], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  });
  for (const shell of shells) {
    const dir = mkdtempSync(join(tmpdir(), "ci-local-lock-"));
    // A self-test started by a run that holds a real slot must not inherit it.
    const { CI_LOCAL_SLOT: _held, CI_LOCAL_SLOT_N: _heldN, ...inherited } = process.env;
    const env = { ...inherited, CI_LOCAL_LOCK_DIR: dir, CI_LOCAL_POLL: "1", CI_LOCAL_SLOTS: "1" };
    const hold = (label, extra = {}) =>
      spawn(shell, ["-c", `${lockScript({ label })}\necho "got $CI_LOCAL_SLOT_N"\nexec sleep 30`], {
        env: { ...env, ...extra },
        stdio: ["ignore", "pipe", "ignore"],
      });
    const tryOnce = (label, extra = {}) => {
      try {
        const out = execFileSync(shell, ["-c", `${lockScript({ label })}\necho "got $CI_LOCAL_SLOT_N"`], {
          env: { ...env, CI_LOCAL_WAIT_MAX: "2", ...extra },
          encoding: "utf8",
        });
        return { code: 0, out };
      } catch (err) {
        return { code: err.status, out: String(err.stdout ?? "") };
      }
    };
    const until = async (pred) => {
      for (let i = 0; i < 50 && !pred(); i++) await new Promise((r) => setTimeout(r, 100));
      return pred();
    };
    const owner = join(dir, "slot-1", "owner");
    const a = hold("lane A");
    try {
      if (!(await until(() => existsSync(owner) && readFileSync(owner, "utf8").split("\n").length >= 4))) {
        bad.push(`[${shell}] the first run never took slot 1`);
        continue;
      }
      const b = tryOnce("lane B");
      if (b.code !== EXIT_NO_SLOT) bad.push(`[${shell}] a second run with slot 1 held exited ${b.code}, not ${EXIT_NO_SLOT}`);
      if (!b.out.includes("lane A")) bad.push(`[${shell}] the waiting run did not name the holder: ${b.out.trim()}`);
      const two = tryOnce("lane B2", { CI_LOCAL_SLOTS: "2" });
      if (two.code !== 0 || !two.out.includes("got 2")) bad.push(`[${shell}] with two slots the second run did not get slot 2`);
      a.kill("SIGKILL");
      await until(() => a.exitCode !== null || a.signalCode !== null);
      const c = tryOnce("lane C", { CI_LOCAL_WAIT_MAX: "5" });
      if (c.code !== 0 || !c.out.includes("got 1")) bad.push(`[${shell}] a slot whose holder was killed was not reclaimed (${c.code})`);
    } finally {
      a.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return bad;
}
