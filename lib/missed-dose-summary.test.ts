import assert from "node:assert/strict";
import { test } from "node:test";

import {
  formatCompactDate,
  formatStatusRange,
  includesMedicationsOutside,
  periodCrossesYear,
  summarizeMissedDoses,
  type MissedDoseInput,
} from "./missed-dose-summary.ts";

const med = (id: string, name = id) => ({ id, name });
const a = med("a", "Atomoxetine");
const b = med("b", "Methylphenidate");
const c = med("c", "Sertraline");

const row = (m: ReturnType<typeof med>, date: string, status: "missed" | "skipped"): MissedDoseInput<typeof m> => ({
  medication: m,
  date,
  status,
});

test("no rows gives an empty summary", () => {
  assert.deepEqual(summarizeMissedDoses([]), []);
});

test("counts and first/last date per status, per medication", () => {
  const summary = summarizeMissedDoses([
    row(b, "2026-11-24", "missed"),
    row(b, "2026-11-01", "missed"),
    row(b, "2026-11-24", "missed"), // three-a-day: same date counted per dose
    row(b, "2026-11-08", "skipped"),
    row(b, "2026-11-20", "skipped"),
    row(a, "2026-11-23", "missed"),
  ]);
  assert.equal(summary.length, 2);
  assert.equal(summary[0].medication.id, "b");
  assert.deepEqual(summary[0].missed, { count: 3, first: "2026-11-01", last: "2026-11-24" });
  assert.deepEqual(summary[0].skipped, { count: 2, first: "2026-11-08", last: "2026-11-20" });
  assert.equal(summary[1].medication.id, "a");
  assert.deepEqual(summary[1].missed, { count: 1, first: "2026-11-23", last: "2026-11-23" });
  assert.equal(summary[1].skipped, null);
});

test("sorted by missed count, then skipped count, then name", () => {
  const summary = summarizeMissedDoses([
    row(c, "2026-11-09", "skipped"),
    row(a, "2026-11-02", "missed"),
    row(b, "2026-11-03", "missed"),
    row(b, "2026-11-04", "skipped"),
    row(b, "2026-11-05", "skipped"),
  ]);
  // b and a both have 1 missed; b has more skipped. c has no missed.
  assert.deepEqual(
    summary.map((r) => r.medication.id),
    ["b", "a", "c"],
  );
  // Equal counts fall back to name.
  const tie = summarizeMissedDoses([row(c, "2026-11-01", "missed"), row(a, "2026-11-01", "missed")]);
  assert.deepEqual(
    tie.map((r) => r.medication.id),
    ["a", "c"],
  );
});

test("a medication with only skipped doses still appears", () => {
  const summary = summarizeMissedDoses([row(c, "2026-11-09", "skipped")]);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].missed, null);
  assert.equal(summary[0].skipped?.count, 1);
});

test("per-medication counts add up to the totals fed in", () => {
  const rows = [
    row(a, "2026-11-01", "missed"),
    row(a, "2026-11-02", "missed"),
    row(b, "2026-11-02", "missed"),
    row(b, "2026-11-03", "skipped"),
    row(c, "2026-11-04", "skipped"),
  ];
  const summary = summarizeMissedDoses(rows);
  const missed = summary.reduce((n, r) => n + (r.missed?.count ?? 0), 0);
  const skipped = summary.reduce((n, r) => n + (r.skipped?.count ?? 0), 0);
  assert.equal(missed, rows.filter((r) => r.status === "missed").length);
  assert.equal(skipped, rows.filter((r) => r.status === "skipped").length);
});

test("compact dates drop the year unless asked", () => {
  assert.equal(formatCompactDate("2026-11-24", false), "Nov 24");
  assert.equal(formatCompactDate("2026-01-05", false), "Jan 5");
  assert.equal(formatCompactDate("2026-11-24", true), "Nov 24, 2026");
});

test("status range text: plural, singular, same-day, none", () => {
  assert.equal(
    formatStatusRange({ count: 11, first: "2026-11-01", last: "2026-11-24" }, false),
    "11 doses · Nov 1 – Nov 24",
  );
  assert.equal(formatStatusRange({ count: 1, first: "2026-11-09", last: "2026-11-09" }, false), "1 dose · Nov 9");
  assert.equal(formatStatusRange({ count: 3, first: "2026-11-09", last: "2026-11-09" }, false), "3 doses · Nov 9");
  assert.equal(formatStatusRange(null, false), "—");
  assert.equal(
    formatStatusRange({ count: 2, first: "2026-12-30", last: "2027-01-02" }, true),
    "2 doses · Dec 30, 2026 – Jan 2, 2027",
  );
});

test("period crossing a year boundary", () => {
  assert.equal(periodCrossesYear("2026-12-15", "2027-01-10"), true);
  assert.equal(periodCrossesYear("2026-11-01", "2026-12-31"), false);
});

test("footer flag: only when a row's medication is outside the adherence set", () => {
  const summary = summarizeMissedDoses([row(a, "2026-11-01", "missed"), row(c, "2026-11-02", "skipped")]);
  assert.equal(includesMedicationsOutside(summary, new Set(["a", "c"])), false);
  assert.equal(includesMedicationsOutside(summary, new Set(["a"])), true);
  assert.equal(includesMedicationsOutside([], new Set()), false);
});
