// Runs a check and says whether it passed. Used by index.ts; tested in test/check.test.mjs.
//
// Checks go through the bash tool, like the model's own commands, so other extensions' checks and time limits apply. One catch:
// after two minutes (or ctrl+b) the pi-background package moves a bash command to the background, and the tool then
// returns "Still running after 2m" WITHOUT an error. That is not a pass: here we wait for the real exit code.
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";

export const CHECK_SECONDS = 600;
const POLL_MS = 5000;

export type Result = { state: "pass" | "fail" | "norun"; text: string };
const NOT_OURS = /^(Blocked by|The user did not allow|Not during)/;
const MOVED = /^Still running after [^\n]*, so it moved to the background as (bg\d+)\./;

const textOf = (r: any): string => (r.content ?? r.result?.content ?? []).map((c: any) => (c.type === "text" ? c.text : "")).join("\n").trim();
const isError = (r: any): boolean => Boolean(r.isError ?? r.result?.isError);
const end = (text: string) => (text.length > 3000 ? `…${text.slice(-3000)}` : text);
const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((done) => {
  if (signal?.aborted) return done();
  const stop = () => { clearTimeout(timer); signal?.removeEventListener("abort", stop); done(); };
  const timer = setTimeout(stop, ms);
  signal?.addEventListener("abort", stop, { once: true });
});

export async function runCheck(ctx: ExtensionToolContext, command: string, signal?: AbortSignal, times = { limitMs: CHECK_SECONDS * 1000, pollMs: POLL_MS }): Promise<Result> {
  const tool = ["bash", "powershell"].find((t) => ctx.tools.some((x) => x.name === t));
  if (!tool) return { state: "norun", text: "there is no shell tool in this session" };
  const deadline = Date.now() + times.limitMs;
  const r: any = await ctx.executeTool(tool, { command, timeout: CHECK_SECONDS }, { signal });
  const text = textOf(r);
  const job = isError(r) ? undefined : MOVED.exec(text)?.[1];
  if (job) return await waitFor(ctx, job, deadline, times, signal);
  if (signal?.aborted) throw new Error("Stopped.");
  if (!isError(r)) return { state: "pass", text: end(text) };
  return { state: !NOT_OURS.test(text) && /exited with code \d+/.test(text) ? "fail" : "norun", text: end(text) };
}

/** Waits for a check that moved to the background. Anything but a clear exit code 0 is not a pass. */
async function waitFor(ctx: ExtensionToolContext, job: string, deadline: number, times: { limitMs: number; pollMs: number }, signal?: AbortSignal): Promise<Result> {
  // Its own signal: when the user stops the run, the job has to be stopped too, and that call must still go through.
  const kill = () => ctx.executeTool("bg_kill", { id: job }, { signal: new AbortController().signal }).catch(() => undefined);
  for (;;) {
    if (signal?.aborted) { await kill(); throw new Error("Stopped."); }
    const r: any = await ctx.executeTool("bg_status", { id: job, lines: 60 }, { signal });
    if (signal?.aborted) continue;
    const text = textOf(r);
    const state = isError(r) ? undefined : new RegExp(`^${job} \\[([^,\\]]+)`).exec(text)?.[1];
    // "bg3 [exit 1, 3m] <command>", then "  log: <file>", then the end of the output
    const output = end(text.replace(/^[\s\S]*?\n {2}log: [^\n]*\n?/, "").trim());
    if (state === undefined) { await kill(); return { state: "norun", text: `the check moved to the background as ${job}, and its result could not be read. ${end(text)}` }; }
    if (state !== "running") {
      const code = /^exit (\d+)$/.exec(state)?.[1];
      if (code === "0") return { state: "pass", text: output };
      return code ? { state: "fail", text: `${output}\n\nCommand exited with code ${code}` } : { state: "norun", text: `the check ended without an exit code (${state}). ${output}` };
    }
    const left = deadline - Date.now();
    if (left <= 0) { await kill(); return { state: "norun", text: `the check was still running after ${Math.round(times.limitMs / 60_000)} minutes, so it was stopped. ${output}` }; }
    await pause(Math.min(times.pollMs, left), signal);
  }
}
