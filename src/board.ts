// The board of a /nonstop run: goals, cards and the rules that keep sessions from inventing work.
// Nothing here knows about Pi, git or a model, so test/board.test.mjs can check it by itself.
//
// Why invented work does not get far:
//   - only goals the user approved exist, and no tool can change them afterwards
//   - a card needs a check command that FAILS now (index.ts runs it), so "tidy up the code" cannot become a card
//   - when a goal's own check passes, the goal is closed and takes no more build cards
//   - every goal has a limited number of cards, and every card a limited number of tries
//   - when the goals are done there are bug hunts, which end after two that find nothing. The first one plays the user
//   - a bug card has to quote the words of the user or of a goal that the bug breaks. The quote is looked up here
//   - then it goes idle. Everything else is written down as an idea, for the user to decide

export const LIMITS = { buildCards: 12, bugCards: 8, bugsPerHunt: 3, tries: 3, dryHunts: 2, hunts: 6, reopen: 2 };

export type Goal = {
  id: number; text: string; check: string; extra: boolean;
  // draft: not approved yet. waiting: an extra that starts after the main goals.
  status: "draft" | "waiting" | "open" | "met" | "stuck";
  reopened: number; why?: string;
};
export type Card = {
  id: number; goal: number; kind: "build" | "bug"; title: string; detail: string; check: string;
  status: "todo" | "active" | "done" | "stuck";
  promise?: string; tries: number; shift: number; why?: string; commit?: string; changedTests?: string[]; stash?: string;
};
export type Board = {
  version: 1; about: string;
  words?: string[];     // what the user typed while planning, unchanged
  decisions?: string[]; // what was agreed while planning. Locked together with the goals
  status: "planning" | "running" | "wrapping" | "paused" | "idle" | "stopped";
  branch?: string; base?: string; web: boolean;
  goals: Goal[]; cards: Card[]; ideas: string[]; notes: string[]; refused: string[]; aside?: string[];
  skipped?: string[];    // bug hunts and re-checks that did not really happen
  turnedDown?: string[]; // reported as bugs, but the scope check said no
  handover?: string; shift: number; hunt: { round: number; dry: number; found: number };
  needVerify: boolean; verified?: { at: string; results: { goal: number; ok: boolean }[] };
  progress: number; startedAt?: string;
  before?: Pick<Board, "about" | "words" | "decisions" | "status">; // what "cancel" goes back to while planning more
};

export const newBoard = (about: string): Board => ({
  version: 1, about, words: [about], decisions: [], status: "planning", web: false, goals: [], cards: [], ideas: [], notes: [], refused: [],
  shift: 0, hunt: { round: 0, dry: 0, found: 0 }, needVerify: false, progress: 0,
});

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const same = (a: string, b: string) => flat(a).toLowerCase() === flat(b).toLowerCase();
export const cut = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
const nextId = (list: { id: number }[]) => list.reduce((m, x) => Math.max(m, x.id), 0) + 1;

export const goalOf = (b: Board, id: number | undefined): Goal => {
  if (!id) throw new Error("goal is missing: give the number of the goal this is for.");
  const g = b.goals.find((x) => x.id === id);
  if (!g) throw new Error(`There is no goal ${id}. Goals: ${b.goals.map((x) => x.id).join(", ") || "none"}.`);
  return g;
};
export const active = (b: Board) => b.cards.find((c) => c.status === "active");

// ---------------------------------------------------------------- planning, while the user is there

export function addGoal(b: Board, text: string, check: string, extra: boolean): Goal {
  if (b.status !== "planning") throw new Error("The goals are locked. Only the user can add goals. Use action \"idea\" instead.");
  if (!flat(text)) throw new Error("text is missing: say what is true when this goal is met.");
  if (!flat(check)) throw new Error("check is missing: give one command that exits with 0 only when this goal is met.");
  if (b.goals.some((g) => same(g.text, text) || same(g.check, check))) throw new Error("There already is a goal with this text or this check.");
  const goal: Goal = { id: nextId(b.goals), text: flat(text), check: check.trim(), extra, status: "draft", reopened: 0 };
  b.goals.push(goal);
  return goal;
}

export function removeGoal(b: Board, id: number | undefined) {
  if (b.status !== "planning" || goalOf(b, id).status !== "draft") throw new Error("This goal is locked. Only the user can change it.");
  b.goals = b.goals.filter((g) => g.id !== id);
}

/** The user wants more on a board that already has work on it. */
export function planMore(b: Board, what: string) {
  b.before ??= { about: b.about, words: [...(b.words ?? [b.about])], decisions: [...(b.decisions ?? [])], status: b.status };
  b.about = cut(`${cut(b.before.about, 300)}; then: ${what}`, 600);
  keepWords(b, what);
}
export function cancelPlan(b: Board) {
  b.goals = b.goals.filter((g) => g.status !== "draft");
  if (b.before) Object.assign(b, b.before);
  else if (b.status === "planning") b.status = "stopped";
  delete b.before;
}

/** The user said go: from here on the goals cannot be changed by a model. */
export function lockGoals(b: Board) {
  const drafts = b.goals.filter((g) => g.status === "draft");
  if (!drafts.length) throw new Error("There are no new goals to work on.");
  for (const g of drafts) g.status = g.extra && b.goals.some((x) => !x.extra && ["draft", "open"].includes(x.status)) ? "waiting" : "open";
  b.hunt = { round: 0, dry: 0, found: 0 };
  b.skipped = [];
  delete b.before;
  b.progress++;
}

// ---------------------------------------------------------------- cards

export type NewCard = { goal: number; kind: "build" | "bug"; title: string; detail: string; check: string; promise?: string };

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Are these really words of the user, of something agreed, or of an approved goal? */
export function promised(b: Board, quote: string | undefined): boolean {
  const q = words((quote ?? "").replace(/^\W*goal\s+\d+\s*(\(extra\))?\s*:/i, ""));
  return q.split(" ").length >= 3 && [...(b.words ?? [b.about]), ...(b.decisions ?? []), ...b.goals.filter((g) => g.status !== "draft").map((g) => g.text)].some((t) => ` ${words(t)} `.includes(` ${q} `));
}

/** Everything about a new card that can be judged without running anything. Throws the reason it is refused. */
export function screenCard(b: Board, c: NewCard) {
  const g = goalOf(b, c.goal);
  const idea = " If it is still worth remembering, use action \"idea\".";
  if (!flat(c.title) || !flat(c.check)) throw new Error("A card needs a title and a check.");
  if (g.status === "draft") throw new Error(`Goal ${g.id} is not approved.`);
  if (g.status === "waiting") throw new Error(`Goal ${g.id} is an extra. It opens by itself when the main goals are met and their bug hunts are over. Nothing is wrong; do what NEXT says.`);
  if (g.status === "stuck") throw new Error(`Goal ${g.id} is stuck and waits for the user.`);
  if (c.kind === "build" && g.status === "met") throw new Error(`Goal ${g.id} is met: its check passes. It takes no more build cards.${idea}`);
  const twins = b.cards.filter((x) => same(x.check, c.check) || (x.goal === c.goal && same(x.title, c.title)));
  // A stuck card may be tried once more in another way.
  const twin = twins.find((x) => x.status !== "stuck");
  if (twins.length > 1 && !twin) throw new Error("This got stuck twice already. Leave it to the user.");
  if (twin) throw new Error(`Card ${twin.id} (${twin.status}) already has this title or this check. Every card needs its own.`);
  if (b.goals.some((x) => x.id !== g.id && same(x.check, c.check))) throw new Error("This is the check of another goal.");
  if (c.kind === "bug" && !promised(b, c.promise)) throw new Error(`A bug card needs "promise": the exact words of the user or of a goal that this bug breaks, copied from what the user asked for (3 words or more).${c.promise ? ` These words are not in there: "${cut(flat(c.promise), 120)}".` : ""} If there are no such words, it is not a bug.${idea}`);
  const count = b.cards.filter((x) => x.goal === g.id && x.kind === c.kind).length;
  if (c.kind === "build" && count >= LIMITS.buildCards) throw new Error(`Goal ${g.id} already had ${count} build cards, which is the limit.`);
  if (c.kind === "bug" && count >= LIMITS.bugCards) throw new Error(`Goal ${g.id} already had ${count} bug cards, which is the limit.${idea}`);
  if (c.kind === "bug" && b.hunt.found >= LIMITS.bugsPerHunt) throw new Error(`This round already has ${LIMITS.bugsPerHunt} bugs. Fix those first.`);
}

export function addCard(b: Board, c: NewCard): Card {
  screenCard(b, c);
  const card: Card = {
    id: nextId(b.cards), goal: c.goal, kind: c.kind, title: cut(flat(c.title), 120), detail: cut(c.detail.trim(), 2000),
    check: c.check.trim(), ...(c.kind === "bug" ? { promise: flat(c.promise ?? "") } : {}), status: "todo", tries: 0, shift: b.shift,
  };
  b.cards.push(card);
  if (c.kind === "bug") b.hunt.found++;
  b.progress++;
  return card;
}

export function startCard(b: Board, id: number | undefined): Card {
  const now = active(b);
  if (now && now.id !== id) throw new Error(`Card ${now.id} is still active. Finish it with "done" or give up on it with "stuck" first.`);
  const card = b.cards.find((c) => c.id === id);
  if (!card) throw new Error(`There is no card ${id}.`);
  if (card.status === "done" || card.status === "stuck") throw new Error(`Card ${card.id} is already ${card.status}.`);
  if (card.status !== "active") b.progress++;
  card.status = "active";
  card.shift = b.shift;
  return card;
}

export function finishCard(b: Board, card: Card, commit?: string, changedTests: string[] = []) {
  Object.assign(card, { status: "done", commit, changedTests, shift: b.shift });
  b.needVerify = true;
  b.progress++;
}

/** True when that was the last try. */
export function failTry(b: Board, card: Card, why: string): boolean {
  card.tries++;
  card.why = cut(flat(why), 400);
  if (card.tries < LIMITS.tries) return false;
  stickCard(b, card, `failed its check ${card.tries} times. Last: ${card.why}`);
  return true;
}

export function stickCard(b: Board, card: Card, why: string) {
  Object.assign(card, { status: "stuck", why: cut(flat(why) || "no reason given", 500), shift: b.shift });
  b.progress++;
}

// ---------------------------------------------------------------- goals during the run

export function goalChecked(b: Board, g: Goal, ok: boolean) {
  if (ok && g.status === "open") { g.status = "met"; b.progress++; }
  if (ok || g.status !== "met") return;
  // It was met and broke again.
  g.reopened++;
  b.progress++;
  if (g.reopened > LIMITS.reopen) Object.assign(g, { status: "stuck", why: "keeps breaking again after it was met" });
  else g.status = "open";
}

export function verified(b: Board, results: { goal: number; ok: boolean }[]) {
  for (const r of results) goalChecked(b, goalOf(b, r.goal), r.ok);
  b.verified = { at: new Date().toISOString(), results };
  b.needVerify = false;
  b.progress++;
}

export function endHunt(b: Board) {
  b.hunt = { round: b.hunt.round + 1, dry: b.hunt.found ? 0 : b.hunt.dry + 1, found: 0 };
  b.progress++;
}

export type Step =
  | { do: "card" | "start"; card: Card }
  | { do: "plan"; goal: Goal }
  | { do: "verify" } | { do: "hunt" } | { do: "idle" };

/** What has to happen next. The model does not choose this. Closes goals and rounds that are used up on the way. */
export function next(b: Board): Step {
  const now = active(b);
  if (now) return { do: "card", card: now };
  const todo = b.cards.find((c) => c.status === "todo");
  if (todo) return { do: "start", card: todo };
  if (b.hunt.found) endHunt(b); // all bugs of that round are dealt with
  for (const g of b.goals.filter((x) => x.status === "open")) {
    if (b.cards.filter((c) => c.goal === g.id && c.kind === "build").length < LIMITS.buildCards) return { do: "plan", goal: g };
    Object.assign(g, { status: "stuck", why: `used all ${LIMITS.buildCards} cards and its check still fails` });
    b.progress++;
  }
  const met = b.goals.some((g) => g.status === "met");
  if (met && b.needVerify) return { do: "verify" };
  if (met && b.hunt.dry < LIMITS.dryHunts && b.hunt.round < LIMITS.hunts) return { do: "hunt" };
  const extras = b.goals.filter((g) => g.status === "waiting");
  if (extras.length) {
    for (const g of extras) g.status = "open";
    b.hunt = { round: 0, dry: 0, found: 0 };
    b.progress++;
    return next(b);
  }
  return { do: "idle" };
}

/** Whole sessions went by without progress: give up on whatever is in the way, so the rest can go on. */
export function skipBlocked(b: Board): string {
  const step = next(b);
  if (step.do === "card" || step.do === "start") {
    stickCard(b, step.card, "several sessions in a row got nowhere with it");
    return `card ${step.card.id}`;
  }
  if (step.do === "plan") {
    Object.assign(step.goal, { status: "stuck", why: "several sessions in a row could not come up with a card for it that passed the rules" });
    b.progress++;
    return `goal ${step.goal.id}`;
  }
  if (step.do === "verify") { b.needVerify = false; b.progress++; (b.skipped ??= []).push("the re-check of all goals together"); return "the re-check of the goals"; }
  if (step.do === "hunt") { (b.skipped ??= []).push(`bug hunt ${b.hunt.round + 1}`); endHunt(b); return "this bug hunt"; }
  return "nothing";
}

// ---------------------------------------------------------------- text

const GOAL_MARK: Record<Goal["status"], string> = { draft: "?", waiting: "…", open: "○", met: "✓", stuck: "✗" };
const HUNTS = [
  "Be the person who asked for this. Start it the way they would, more than once, with everything left at its defaults, and use it from start to end. Look at exactly what appears on their screen, not only at what the code or the tests say. If it behaves differently in a real terminal, window or browser than in a test, look at the real case. Then go through the user's own words one by one: is each thing really there, and can they see it, reach it and use it?",
  "Use it like a new user would, following only the README or the help text. Then try odd but realistic input.",
  "Try the edges: empty input, huge input, wrong types, missing files, special characters, running it twice.",
  "Compare the exact words of each goal with what the code really does, one promise at a time.",
  "Make things fail halfway (missing permission, broken file, stopped process) and look at what is left behind.",
];

export const goalLine = (g: Goal) => `${GOAL_MARK[g.status]} Goal ${g.id}${g.extra ? " (extra)" : ""}: ${g.text}${g.status === "waiting" ? " (opens by itself after the main goals)" : ""}\n    check: ${g.check}${g.why ? `\n    ${g.why}` : ""}`;
const cardLine = (c: Card) => `- Card ${c.id} [${c.kind}, goal ${c.goal}] ${c.title}`;

/** What the user wanted. Every session, every helper and the scope judge get this straight from the board, never from
 *  a summary, so it reads the same in session 50 as in session 1. Holds nothing that changes during the run. */
export function charter(b: Board): string {
  return [
    "WHAT THE USER ASKED FOR (their own words)", ...(b.words ?? [b.about]).map((w) => `> ${w.replace(/\n/g, "\n> ")}`),
    ...(b.decisions?.length ? ["", "AGREED WITH THE USER", ...b.decisions.map((d) => `- ${d}`)] : []),
    "", "GOALS (approved by the user and locked; these decide, the words above explain them)",
    ...b.goals.filter((g) => g.status !== "draft").map((g) => `- Goal ${g.id}${g.extra ? " (extra)" : ""}: ${g.text}\n  proven by: ${g.check}`),
  ].join("\n");
}
/** Keeps what the user types. A very long talk loses its middle, never its start. */
export function keepWords(b: Board, text: string) {
  const all = [...(b.words ?? [b.about]), cut(text.trim(), 6000)];
  b.words = all.length > 30 ? [all[0], ...all.slice(-29)] : all;
}

/** The board as a session sees it. Short, because every session starts with it. */
export function snapshot(b: Board): string {
  const by = (s: Card["status"]) => b.cards.filter((c) => c.status === s);
  const out = [`Project: ${cut(b.about, 300)}`, "", "GOALS", ...b.goals.map(goalLine)];
  const now = active(b);
  if (now) out.push("", "ACTIVE", cardLine(now), `  ${now.detail}`, `  check: ${now.check}`, `  failed tries so far: ${now.tries} of ${LIMITS.tries}${now.why ? `. Last: ${now.why}` : ""}`);
  if (by("todo").length) out.push("", "TO DO", ...by("todo").map(cardLine));
  if (by("stuck").length) out.push("", "STUCK (leave these to the user)", ...by("stuck").slice(-8).map((c) => `${cardLine(c)}: ${cut(c.why ?? "", 160)}`));
  if (by("done").length) out.push("", `DONE (${by("done").length}, newest last)`, ...by("done").slice(-10).map(cardLine));
  const older = b.notes.length - 20;
  if (b.notes.length) out.push("", `NOTES${older > 0 ? ` (newest 20; ${older} older ones: action "notes")` : ""}`, ...b.notes.slice(-20).map((n) => `- ${cut(n, 400)}`));
  return out.join("\n");
}

/** The instruction for the next step. */
export function stepText(b: Board, step: Step = next(b)): string {
  switch (step.do) {
    case "card":
      return `Continue card ${step.card.id} ("${step.card.title}"). Look at what is already there (git status, git diff), hand the rest to a helper, then call board with action "done" and card ${step.card.id}.`;
    case "start":
      return `Call board with action "start" and card ${step.card.id} ("${step.card.title}").`;
    case "plan":
      return `Goal ${step.goal.id} is open: "${step.goal.text}". Its check still fails: ${step.goal.check}\nLook at the project, then add 1 to 5 small cards that together make that check pass (board, action "add"). Only what the goal needs. A card's check has to fail now and pass once the card is done, for example a new test for exactly that piece. If the goal is small, one card with the goal's own check is best.`;
    case "verify":
      return `All open goals are met. Call board with action "verify" to run every goal's check again.`;
    case "hunt":
      return `Bug hunt ${b.hunt.round + 1}. Send one helper to look for real bugs in what was built, without changing any files in the project (temporary files go in the system temp folder). Its angle: ${HUNTS[b.hunt.round % HUNTS.length]}\nA bug is something that breaks what the user asked for and that a command can show. Something they asked for that is there in the code but that they never see or cannot reach is a bug too, even when its test passes. Not bugs: style, structure, features nobody asked for, speed nobody asked for. Tell the helper to report for each bug one command that shows it and what that command printed.\nAdd each real bug as a card (action "add", kind "bug") with "promise" (the exact words of the user or a goal that it breaks), "proof" (the command that shows the bug now) and "check" (fails now, passes once it is fixed; it may be a new test that the helper still has to write). Finding nothing is a good and normal result: then call board with action "hunt_done" and say in text what was tried.`;
    case "idle":
      return "Everything is done. Stop here.";
  }
}

export const summaryLine = (b: Board) => {
  const n = (s: Card["status"]) => b.cards.filter((c) => c.status === s).length;
  return `goals ${b.goals.filter((g) => g.status === "met").length}/${b.goals.length} · cards ${n("done")} done, ${n("todo") + n("active")} to go${n("stuck") ? `, ${n("stuck")} stuck` : ""} · session ${b.shift}`;
};

/** The few lines above the editor. */
export function widget(b: Board): string[] {
  const now = active(b);
  return [`nonstop: ${b.status} · ${summaryLine(b)}`, ...(now ? [`  now: card ${now.id} ${cut(now.title, 90)}`] : [])];
}

const list = (title: string, lines: string[]) => (lines.length ? ["", `## ${title}`, "", ...lines] : []);

/** What the user reads in the morning. Made from the board, not written by a model, so it cannot be prettier than the truth. */
export function report(b: Board): string {
  const of = (s: Card["status"]) => b.cards.filter((c) => c.status === s);
  const checked = b.verified ? `Goals last re-checked: ${new Date(b.verified.at).toLocaleString()}.` : "";
  const later = b.needVerify ? " Something changed after that, or they were never all re-checked together." : "";
  const tests = of("done").filter((c) => c.changedTests?.length);
  return [
    `# Nonstop report: ${cut(b.about, 200)}`, "",
    `${summaryLine(b)}. Started ${b.startedAt ? new Date(b.startedAt).toLocaleString() : "?"}, written ${new Date().toLocaleString()}.`,
    `${checked}${later}`.trim(),
    ...list("Checked less than planned", (b.skipped ?? []).map((s) => `- Skipped: ${s}. Several sessions in a row got nowhere with it, so there may be bugs nobody looked for.`)),
    ...list("Goals", b.goals.map((g) => `- ${GOAL_MARK[g.status]} **${g.status}** ${g.text}${g.why ? ` (${g.why})` : ""}\n  - check: \`${g.check}\``)),
    ...list("Needs you", [
      ...of("stuck").map((c) => `- Card ${c.id}: ${c.title}. ${c.why}${c.stash ? ` The unfinished work is kept in git stash as "${c.stash}".` : ""}`),
      ...[...new Set(b.refused)].map((r) => `- Not allowed while you were away: ${r}`),
    ]),
    ...list("Reported as bugs, but turned down by the scope check (worth a look)", (b.turnedDown ?? []).map((t) => `- ${t}`)),
    ...list("Not finished", [...of("active"), ...of("todo")].map((c) => `${cardLine(c)}${c.status === "active" ? " (started; its changes are not committed)" : ""}`)),
    ...list("Look at these first", tests.map((c) => `- Card ${c.id} changed or deleted tests that already existed: ${c.changedTests!.join(", ")}`)),
    ...list("Set aside (stray files, kept in git stash)", (b.aside ?? []).map((x) => `- ${x}`)),
    ...list("Done", of("done").map((c) => `${cardLine(c)}${c.commit ? ` (${c.commit})` : " (nothing had to change)"}`)),
    ...list("Ideas (nobody worked on these)", b.ideas.map((i) => `- ${i}`)),
    ...(b.branch ? list("See the changes", ["```", `git log --oneline ${b.base}..${b.branch}`, `git diff ${b.base} ${b.branch}`, "```"]) : []),
    "",
  ].join("\n");
}
