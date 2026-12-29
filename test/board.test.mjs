// node --test test/board.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import * as B from "../src/board.ts";

const start = (extra = false) => {
  const b = B.newBoard("demo");
  B.addGoal(b, "It adds numbers together.", "node --test add", false);
  if (extra) B.addGoal(b, "has colours", "node --test colour", true);
  B.lockGoals(b);
  b.status = "running";
  return b;
};
const card = (n, more = {}) => ({ goal: 1, kind: "build", title: `piece ${n}`, detail: "", check: `check ${n}`, ...(more.kind === "bug" ? { promise: "adds numbers together" } : {}), ...more });
const build = (b, n, more) => { const c = B.addCard(b, card(n, more)); B.startCard(b, c.id); B.finishCard(b, c); return c; };

test("goals are locked after go", () => {
  const b = start();
  assert.throws(() => B.addGoal(b, "more", "x", false), /locked/);
  assert.throws(() => B.removeGoal(b, 1), /locked/);
});
test("a met goal takes no build cards, but does take bugs", () => {
  const b = start();
  build(b, 1);
  B.goalChecked(b, b.goals[0], true);
  assert.throws(() => B.addCard(b, card(2)), /takes no more build cards/);
  assert.equal(B.addCard(b, card(3, { kind: "bug" })).kind, "bug");
});
test("no twins, and no check of another goal", () => {
  const b = start(true);
  B.addCard(b, card(1));
  assert.throws(() => B.addCard(b, card(1, { title: "other" })), /already has/);
  assert.throws(() => B.addCard(b, card(2, { title: "Piece  1" })), /already has/);
  assert.throws(() => B.addCard(b, card(2, { check: "node --test colour" })), /another goal/);
  assert.throws(() => B.addCard(b, card(2, { goal: NaN })), /goal is missing/);
  assert.equal(B.addCard(b, card(2, { check: "node --test add" })).id, 2); // its own goal is fine
});
test("a goal that eats all its cards gets stuck, and the run ends", () => {
  const b = start();
  for (let i = 0; i < B.LIMITS.buildCards; i++) { assert.equal(B.next(b).do, "plan"); build(b, i); }
  assert.equal(B.next(b).do, "idle");
  assert.equal(b.goals[0].status, "stuck");
});
test("a stuck card gets one second approach", () => {
  const b = start();
  for (let i = 0; i < 2; i++) B.stickCard(b, B.addCard(b, card(1)), "no");
  assert.throws(() => B.addCard(b, card(1)), /stuck twice/);
});
test("three failed tries set a card aside", () => {
  const b = start(), c = B.addCard(b, card(1));
  B.startCard(b, c.id);
  assert.equal(B.failTry(b, c, "no"), false);
  assert.equal(B.failTry(b, c, "no"), false);
  assert.equal(B.failTry(b, c, "no"), true);
  assert.equal(c.status, "stuck");
});
test("a bug has to break words that are really there", () => {
  const b = start(true);
  B.keepWords(b, "Show me a high-score list, please.");
  b.decisions.push("Saves go to save.json");
  for (const promise of [undefined, "", "a list", "must be fast and pretty", "together please show"]) assert.throws(() => B.screenCard(b, card(9, { kind: "bug", promise })), /exact words/);
  for (const promise of ["a high score list", "\u201Cadds numbers together\u201D", "Saves go to  SAVE.json", "Goal 1: It adds numbers together."]) B.screenCard(b, card(9, { kind: "bug", promise }));
});
test("a skipped hunt is said out loud, and a new go starts clean", () => {
  const b = start();
  build(b, 1); B.goalChecked(b, b.goals[0], true); B.verified(b, [{ goal: 1, ok: true }]);
  B.skipBlocked(b);
  assert.deepEqual(b.skipped, ["bug hunt 1"]);
  b.turnedDown = ["odd crash: not needed"];
  for (const s of ["Skipped: bug hunt 1", "odd crash"]) assert.ok(B.report(b).includes(s));
  b.status = "planning"; B.addGoal(b, "one more thing", "x", false); B.lockGoals(b);
  assert.deepEqual(b.skipped, []);
});
test("asking for more keeps the whole request, and cancel forgets it", () => {
  const b = start(), long = "Point one. ".repeat(200) + "LAST POINT";
  b.status = "idle"; b.decisions.push("SQLite");
  const before = JSON.stringify([b.about, b.words, b.decisions, b.status]);
  B.planMore(b, long); b.status = "planning"; b.decisions.push("junk"); B.addGoal(b, "a new thing", "y", false);
  assert.ok(B.charter(b).includes("LAST POINT"));
  B.cancelPlan(b);
  assert.equal(JSON.stringify([b.about, b.words, b.decisions, b.status]), before);
  assert.equal(b.goals.length, 1);
});
test("the first hunt plays the user", () => {
  const b = start();
  build(b, 1); B.goalChecked(b, b.goals[0], true); B.verified(b, [{ goal: 1, ok: true }]);
  assert.match(B.stepText(b), /Be the person who asked/);
});
test("goals, check, hunts, extras, hunts, idle", () => {
  const b = start(true), seen = [];
  for (let i = 0; i < 40; i++) {
    const s = B.next(b);
    seen.push(s.do);
    if (s.do === "idle") break;
    if (s.do === "plan") { build(b, i, { goal: s.goal.id }); B.goalChecked(b, s.goal, true); }
    if (s.do === "verify") B.verified(b, b.goals.filter((g) => g.status === "met").map((g) => ({ goal: g.id, ok: true })));
    if (s.do === "hunt") B.endHunt(b);
  }
  assert.deepEqual(seen, ["plan", "verify", "hunt", "hunt", "plan", "verify", "hunt", "hunt", "idle"]);
});
test("hunts end even if they always find something", () => {
  const b = start();
  build(b, 0);
  B.goalChecked(b, b.goals[0], true);
  let n = 0;
  for (let i = 1; i < 200; i++) {
    const s = B.next(b);
    if (s.do === "idle") { n = i; break; }
    if (s.do === "verify") B.verified(b, [{ goal: 1, ok: true }]);
    if (s.do === "hunt") { try { build(b, i, { kind: "bug" }); } catch { B.endHunt(b); } }
  }
  assert.ok(n > 0 && b.cards.length <= 1 + B.LIMITS.bugCards);
});
test("a goal that keeps breaking gets stuck", () => {
  const b = start(), g = b.goals[0];
  for (let i = 0; i <= B.LIMITS.reopen; i++) { B.goalChecked(b, g, true); B.goalChecked(b, g, false); }
  assert.equal(g.status, "stuck");
});
test("skipBlocked always gets to idle", () => {
  const b = start(true);
  B.addCard(b, card(1));
  let i = 0;
  while (B.next(b).do !== "idle" && i++ < 50) B.skipBlocked(b);
  assert.equal(B.next(b).do, "idle");
});
test("the report names what needs the user", () => {
  const b = start(), c = B.addCard(b, card(1));
  B.startCard(b, c.id); B.stickCard(b, c, "needs a key");
  b.ideas.push("dark mode"); b.refused.push("Pi wants to delete files");
  const r = B.report(b);
  for (const s of ["needs a key", "dark mode", "delete files"]) assert.ok(r.includes(s));
});
test("the charter keeps the user's words and does not change during the run", () => {
  const b = start();
  B.keepWords(b, "No accounts, please.\nEver.");
  b.decisions.push("SQLite, not a server");
  const before = B.charter(b);
  build(b, 1); B.goalChecked(b, b.goals[0], true); b.handover = "x";
  for (let i = 0; i < 99; i++) b.notes.push("note " + i);
  assert.equal(B.charter(b), before);
  for (const s of ["> demo", "> No accounts, please.", "SQLite", "adds numbers"]) assert.ok(before.includes(s));
  for (let i = 0; i < 99; i++) B.keepWords(b, "w" + i);
  assert.equal(b.words[0], "demo");
});
