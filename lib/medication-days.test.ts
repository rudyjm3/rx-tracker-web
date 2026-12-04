import assert from "node:assert/strict";
import { test } from "node:test";

process.env.TZ = "America/Los_Angeles";
import { activeDaysOnMedication, wasActiveDuring } from "./medication-days.ts";

const ev = (event: string, day: string) => ({ event, event_at: `${day}T12:00:00Z` });

test("no start date", () => {
  assert.equal(activeDaysOnMedication(null, [], "2026-10-22"), null);
});

test("still active counts through asOf, inclusive", () => {
  assert.equal(activeDaysOnMedication("2026-10-22", [], "2026-10-22"), 1);
  assert.equal(activeDaysOnMedication("2026-10-01", [], "2026-10-10"), 10);
});

test("discontinued once stops counting at discontinue date", () => {
  const events = [ev("discontinued", "2026-10-05")];
  assert.equal(activeDaysOnMedication("2026-10-01", events, "2026-10-22"), 5);
});

test("discontinued, resumed 2 weeks later, discontinued again", () => {
  const events = [
    ev("discontinued", "2026-10-05"),
    ev("resumed", "2026-10-19"),
    ev("discontinued", "2026-10-25"),
  ];
  // Oct 1-5 (5) + Oct 19-25 (7)
  assert.equal(activeDaysOnMedication("2026-10-01", events, "2026-11-30"), 12);
});

test("resumed and still active runs to asOf", () => {
  const events = [ev("discontinued", "2026-10-05"), ev("resumed", "2026-10-19")];
  assert.equal(activeDaysOnMedication("2026-10-01", events, "2026-10-22"), 5 + 4);
});

test("same-day discontinue and resume counts the day once", () => {
  const events = [ev("discontinued", "2026-10-05"), ev("resumed", "2026-10-05")];
  assert.equal(activeDaysOnMedication("2026-10-01", events, "2026-10-10"), 10);
});

test("unsorted events and stray resume are tolerated", () => {
  const events = [
    ev("discontinued", "2026-10-05"),
    ev("resumed", "2026-10-02"),
  ];
  assert.equal(activeDaysOnMedication("2026-10-01", events, "2026-10-22"), 5);
});

test("events after asOf are ignored", () => {
  const events = [ev("discontinued", "2026-10-25")];
  assert.equal(activeDaysOnMedication("2026-10-01", events, "2026-10-10"), 10);
});

test("event timestamps use the local calendar date, not UTC", () => {
  // 8 PM Pacific on Oct 5 is 03:00 UTC on Oct 6.
  const events = [{ event: "discontinued", event_at: "2026-10-06T03:00:00Z" }];
  assert.equal(activeDaysOnMedication("2026-10-01", events, "2026-10-22"), 5);
});

test("wasActiveDuring excludes meds discontinued before the range", () => {
  const events = [ev("discontinued", "2026-09-21")];
  assert.equal(wasActiveDuring("2026-09-04", events, "2026-09-22", "2026-10-22"), false);
});

test("wasActiveDuring includes meds discontinued mid-range or on its first day", () => {
  assert.equal(wasActiveDuring("2026-01-01", [ev("discontinued", "2026-10-20")], "2026-09-22", "2026-10-22"), true);
  assert.equal(wasActiveDuring("2026-01-01", [ev("discontinued", "2026-09-22")], "2026-09-22", "2026-10-22"), true);
});

test("wasActiveDuring excludes meds started after the range and includes resumed ones", () => {
  assert.equal(wasActiveDuring("2026-11-01", [], "2026-09-22", "2026-10-22"), false);
  const events = [ev("discontinued", "2026-08-01"), ev("resumed", "2026-10-01")];
  assert.equal(wasActiveDuring("2026-01-01", events, "2026-09-22", "2026-10-22"), true);
});

test("wasActiveDuring excludes meds whose end date is before the range", () => {
  assert.equal(wasActiveDuring("2026-01-01", [], "2026-09-22", "2026-10-22", "2026-09-21"), false);
  assert.equal(wasActiveDuring("2026-01-01", [], "2026-09-22", "2026-10-22", "2026-09-22"), true);
  assert.equal(wasActiveDuring("2026-01-01", [], "2026-09-22", "2026-10-22", null), true);
});

test("wasActiveDuring treats a missing start date as active", () => {
  assert.equal(wasActiveDuring(null, [], "2026-09-22", "2026-10-22"), true);
});

import { wasActiveOnLocalDate } from "./medication-days.ts";

// Local (America/Los_Angeles, set above) instants, as the clients send them.
const endOfDay = (y: number, m: number, d: number) => new Date(y, m - 1, d, 23, 59, 59).toISOString();
const startOfDay = (y: number, m: number, d: number) => new Date(y, m - 1, d, 0, 0, 0).toISOString();
const moment = (y: number, m: number, d: number) => new Date(y, m - 1, d, 10, 30, 0).toISOString();

test("replay: no events means active", () => {
  assert.equal(wasActiveOnLocalDate([], "2026-11-01"), true);
});

test("replay: backdated last day is active through that day only", () => {
  const events = [{ event: "discontinued", event_at: endOfDay(2026, 11, 27) }];
  assert.equal(wasActiveOnLocalDate(events, "2026-11-27"), true);
  assert.equal(wasActiveOnLocalDate(events, "2026-11-28"), false);
  assert.equal(wasActiveOnLocalDate(events, "2026-12-03"), false);
});

test("replay: a discontinue stamped at a moment stops that day", () => {
  const events = [{ event: "discontinued", event_at: moment(2026, 12, 3) }];
  assert.equal(wasActiveOnLocalDate(events, "2026-12-02"), true);
  assert.equal(wasActiveOnLocalDate(events, "2026-12-03"), false);
});

test("replay: resume from the start of its first day", () => {
  const events = [
    { event: "discontinued", event_at: endOfDay(2026, 11, 10) },
    { event: "resumed", event_at: startOfDay(2026, 11, 20) },
  ];
  assert.equal(wasActiveOnLocalDate(events, "2026-11-10"), true);
  assert.equal(wasActiveOnLocalDate(events, "2026-11-15"), false);
  assert.equal(wasActiveOnLocalDate(events, "2026-11-19"), false);
  assert.equal(wasActiveOnLocalDate(events, "2026-11-20"), true);
});

test("replay: unsorted events", () => {
  const events = [
    { event: "resumed", event_at: startOfDay(2026, 11, 20) },
    { event: "discontinued", event_at: endOfDay(2026, 11, 10) },
  ];
  assert.equal(wasActiveOnLocalDate(events, "2026-11-15"), false);
  assert.equal(wasActiveOnLocalDate(events, "2026-11-25"), true);
});
