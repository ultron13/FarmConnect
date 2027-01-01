import { describe, expect, test } from "vitest";
import { STATES } from "../shared/api.js";
import { readConfig } from "../server/src/config.js";
import { commissionOf } from "../server/src/money.js";
import { deadlines } from "../server/src/parts.js";
import { sign, signatureIsRight } from "../server/src/provider.js";
import { actionsFor, atDeadline, ENDS, MOVES } from "../server/src/states.js";

const good = { DATABASE_URL: "postgres://x", WORKER_DATABASE_URL: "postgres://y", PRETEND_PROVIDER_SECRET: "x".repeat(32) };

describe("commission", () => {
  // Worked out by hand.
  test.each([
    [8000, 1000, 800], [999, 1000, 100], [994, 1000, 99], [995, 1000, 100], [5, 1000, 1], [4, 1000, 0], [10001, 1250, 1250], [8000, 0, 0],
  ])("%i cents at %i is %i", (total, rate, expected) => {
    expect(commissionOf(total, rate)).toBe(expected);
  });
});

describe("states", () => {
  const unfinished = STATES.filter((state) => !ENDS.includes(state));

  test.each(unfinished)("%s has a last deadline, and it ends or moves on", (state) => {
    expect(deadlines(readConfig(good), state, new Date()).deadlineAt).toBeInstanceOf(Date);
    for (const handedOver of [true, false]) {
      const name = atDeadline(state, handedOver)!;
      expect(MOVES[name].from).toContain(state);
      expect(MOVES[name].by).toContain("system");
      expect(ENDS).toContain(MOVES[name].to);
    }
  });
  test.each(ENDS)("nothing leaves %s", (state) => {
    expect(Object.values(MOVES).filter((move) => move.from.includes(state))).toEqual([]);
    expect(atDeadline(state, false)).toBeNull();
    for (const by of ["buyer", "seller", "staff"] as const) {
      expect(actionsFor(by, { state, late: true, handedOver: false, answered: false, mayCancelPaid: true })).toEqual([]);
    }
  });
  test("an undecided dispute goes to the buyer, unless the code proves the handover", () => {
    expect(atDeadline("disputed", false)).toBe("decided_for_buyer");
    expect(atDeadline("disputed", true)).toBe("decided_for_seller");
  });
});

describe("the provider's signature", () => {
  const body = Buffer.from('{"a":1}');
  const now = Math.floor(Date.now() / 1000);
  test("is right for the same bytes", () => expect(signatureIsRight("s", body, sign("s", body))).toBe(true));
  test.each([
    ["other bytes", Buffer.from('{"a":2}'), sign("s", body)], ["another secret", body, sign("x", body)],
    ["an old message", body, sign("s", body, now - 301)], ["one from the future", body, sign("s", body, now + 400)],
    ["another time on it", body, sign("s", body).replace(/t=\d+/, `t=${now - 1}`)],
    ["nothing", body, undefined], ["nonsense", body, "t=1,v1=zz"],
  ])("is refused for %s", (_, bytes, header) => expect(signatureIsRight("s", bytes, header)).toBe(false));
});

describe("settings", () => {
  test("good ones are taken", () => expect(readConfig(good).noShowHours).toBe(24));
  test.each([
    ["production", { ...good, NODE_ENV: "production" }, /does not run in production/],
    ["no database", { ...good, DATABASE_URL: "" }, /DATABASE_URL is missing/],
    ["no database for the jobs", { ...good, WORKER_DATABASE_URL: "" }, /WORKER_DATABASE_URL is missing/],
    ["a short secret", { ...good, PRETEND_PROVIDER_SECRET: "short" }, /32 characters/],
    ["hours that are no number", { ...good, NO_SHOW_HOURS: "soon" }, /NO_SHOW_HOURS/],
    ["hours below one", { ...good, DISPUTE_HOURS: "0" }, /DISPUTE_HOURS/],
    ["all of it as commission", { ...good, COMMISSION_BASIS_POINTS: "10000" }, /below 10000/],
  ])("it refuses to start with %s", (_, env, message) => expect(() => readConfig(env)).toThrow(message));
});
