import assert from "node:assert/strict";
import { test } from "node:test";

import { doseAtDate, groupDoseChangesByMedication, type DoseChangeLike } from "./dose-at-date.ts";
import { dayBeforeLocalDate, firstDayEventAt, isFutureLocalDate, lastDayEventAt, todayLocalDate } from "./effective-date.ts";

const med = { id: "m1", name: "Atomoxetine", dose: "25 mg", dose_amount: 25, dose_unit: "mg" };

// Two changes, noon local so the local date is unambiguous in any time zone.
const noon = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12, 0, 0).toISOString();
const changes: DoseChangeLike[] = [
  { id: "c1", changed_at: noon(2026, 11, 10), old_dose_amount: 10, old_dose_unit: "mg", new_dose_amount: 18, new_dose_unit: "mg" },
  { id: "c2", changed_at: noon(2026, 12, 1), old_dose_amount: 18, old_dose_unit: "mg", new_dose_amount: 25, new_dose_unit: "mg" },
];

test("no changes: the current dose", () => {
  assert.equal(doseAtDate(med, [], "2026-01-01"), med);
});

test("before the first change: the first change's old dose", () => {
  const r = doseAtDate(med, changes, "2026-11-09");
  assert.equal(r.dose_amount, 10);
  assert.equal(r.dose, "10 mg");
});

test("on the day of a change: the new dose (inclusive)", () => {
  assert.equal(doseAtDate(med, changes, "2026-11-10").dose_amount, 18);
});

test("between two changes", () => {
  assert.equal(doseAtDate(med, changes, "2026-11-30").dose_amount, 18);
});

test("after the last change", () => {
  const r = doseAtDate(med, changes, "2026-12-15");
  assert.equal(r.dose_amount, 25);
  assert.equal(r.dose, "25 mg");
});

test("unsorted input and a unit change", () => {
  const r = doseAtDate(
    med,
    [
      { id: "b", changed_at: noon(2026, 12, 1), old_dose_amount: 1, old_dose_unit: "g", new_dose_amount: 500, new_dose_unit: "mg" },
      { id: "a", changed_at: noon(2026, 11, 1), old_dose_amount: 500, old_dose_unit: "mcg", new_dose_amount: 1, new_dose_unit: "g" },
    ],
    "2026-10-01",
  );
  assert.equal(r.dose_amount, 500);
  assert.equal(r.dose_unit, "mcg");
});

test("groups changes by medication", () => {
  const g = groupDoseChangesByMedication([
    { ...changes[0], medication_id: "a" },
    { ...changes[1], medication_id: "b" },
    { ...changes[1], medication_id: "a" },
  ]);
  assert.equal(g.get("a")?.length, 2);
  assert.equal(g.get("b")?.length, 1);
});

test("effective dates: today means now, past days map to day edges", () => {
  const now = new Date(2026, 11, 4, 15, 30);
  assert.equal(todayLocalDate(now), "2026-12-04");
  assert.equal(lastDayEventAt("2026-12-04", now), undefined);
  assert.equal(firstDayEventAt("2026-12-04", now), undefined);

  const last = new Date(lastDayEventAt("2026-11-27", now)!);
  assert.deepEqual([last.getFullYear(), last.getMonth(), last.getDate(), last.getHours(), last.getMinutes(), last.getSeconds()], [2026, 10, 27, 23, 59, 59]);
  const first = new Date(firstDayEventAt("2026-11-27", now)!);
  assert.deepEqual([first.getDate(), first.getHours(), first.getMinutes()], [27, 0, 0]);

  assert.equal(isFutureLocalDate("2026-12-05", now), true);
  assert.equal(isFutureLocalDate("2026-12-04", now), false);
});

test("day before crosses month and year boundaries", () => {
  assert.equal(dayBeforeLocalDate("2026-12-01"), "2026-11-30");
  assert.equal(dayBeforeLocalDate("2027-01-01"), "2026-12-31");
  assert.equal(dayBeforeLocalDate("2026-03-01"), "2026-02-28");
});
