// node --test test/check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCheck } from "../src/check.ts";

const MOVED = "Still running after 2m, so it moved to the background as bg7. You will be notified when it exits; check it with bg_status, or stop it with bg_kill if it shouldn't take this long.\nOutput so far:\nok 1\nlog: C:\\x\\bg7.log";
const status = (state, out = "all output") => `bg7 [${state}, 3m] node --test\n  second line of the command\n  log: C:\\x\\bg7.log\n${out}`;
const FAST = { limitMs: 60_000, pollMs: 1 };
/** answers: what each call of a tool returns in turn; the last one repeats. An Error is a failed call. */
function fake(answers) {
  const calls = [];
  return { calls, tools: [{ name: "bash" }], executeTool: async (name, args, options) => {
    calls.push(name);
    const list = answers[name] ?? ["ok"], a = list.length > 1 ? list.shift() : list[0];
    const v = typeof a === "function" ? a(options) : a;
    return { isError: v instanceof Error, result: { content: [{ type: "text", text: v instanceof Error ? v.message : v }] } };
  } };
}

test("quick checks: pass, fail, blocked", async () => {
  assert.equal((await runCheck(fake({ bash: ["fine"] }), "x")).state, "pass");
  assert.equal((await runCheck(fake({ bash: [new Error("no\n\nCommand exited with code 1")] }), "x")).state, "fail");
  assert.equal((await runCheck(fake({ bash: [new Error("Blocked by guard: exited with code 1")] }), "x")).state, "norun");
});
test("a check that moved to the background waits for its exit code", async () => {
  const good = fake({ bash: [MOVED], bg_status: [status("running"), status("running"), status("exit 0")] });
  const r = await runCheck(good, "x", undefined, FAST);
  assert.deepEqual(r, { state: "pass", text: "all output" });
  assert.deepEqual(good.calls, ["bash", "bg_status", "bg_status", "bg_status"]);
  const bad = await runCheck(fake({ bash: [MOVED], bg_status: [status("running"), status("exit 1", "not ok 2")] }), "x", undefined, FAST);
  assert.equal(bad.state, "fail");
  assert.match(bad.text, /not ok 2[\s\S]*exited with code 1/);
});
test("no clear exit code is never a pass", async () => {
  for (const s of ["exit null", "killed", "failed"]) assert.equal((await runCheck(fake({ bash: [MOVED], bg_status: [status(s)] }), "x", undefined, FAST)).state, "norun", s);
  assert.equal((await runCheck(fake({ bash: [MOVED], bg_status: [new Error("No job bg7")] }), "x", undefined, FAST)).state, "norun");
});
test("too long: stopped, and not a pass", async () => {
  const f = fake({ bash: [MOVED], bg_status: [status("running")] });
  assert.equal((await runCheck(f, "x", undefined, { limitMs: 20, pollMs: 5 })).state, "norun");
  assert.equal(f.calls.at(-1), "bg_kill");
});
test("stopping the run stops the job too", async () => {
  const c = new AbortController();
  let live;
  const f = fake({ bash: [MOVED], bg_status: [() => { setTimeout(() => c.abort(), 5); return status("running"); }], bg_kill: [(o) => { live = !o.signal.aborted; return "Stopping bg7"; }] });
  await assert.rejects(runCheck(f, "x", c.signal, { limitMs: 60_000, pollMs: 30_000 }), /Stopped/);
  assert.equal(live, true);
});
