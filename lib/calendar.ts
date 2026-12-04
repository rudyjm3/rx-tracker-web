import { finalizeMissedDoses, getCalendarLogs, type CalendarLogRow } from "@/lib/dose-logs";
import { wasActiveOnLocalDate } from "@/lib/medication-days";
import { generateDaySlots } from "@/lib/schedule";
import { doseAtDate, groupDoseChangesByMedication } from "@/lib/dose-at-date";
import { formatLate, localDateString, minutesLate, to12h } from "@/lib/utils";
import type {
  DoseLogStatus,
  Medication,
  MedicationGroup,
  MedicationGroupMember,
  MedicationDoseChange,
  MedicationStatusEvent,
} from "@/lib/types/medications";

/**
 * Reconstructs whether a medication was active on local calendar `date`, by
 * replaying its status events (a backdated "last day" counts as active
 * through that day; see wasActiveOnLocalDate) rather than trusting the
 * medication's current `active` flag (which only reflects "right now").
 * No prior event at/before that date means the medication's default
 * (active-since-creation) state. Port of the reference PHP app's
 * wasMedicationActiveOnDate.
 */
export function wasActiveOnDate(
  medicationId: string,
  date: string,
  statusEvents: MedicationStatusEvent[],
): boolean {
  return wasActiveOnLocalDate(
    statusEvents.filter((e) => e.medication_id === medicationId),
    date,
  );
}

/**
 * Currently-inactive medications that were nonetheless active as of `date`
 * — so calendar backfill can finalize missed doses for medications
 * discontinued after that date instead of silently skipping them (the
 * caller's "active medications" list only reflects "right now"). Requires
 * an actual status event to exist before trusting the reconstruction: a
 * medication with zero events has genuinely unknown history and is
 * skipped rather than assumed active for every past date.
 */
export function historicallyActiveMedications(
  date: string,
  inactiveMedications: Medication[],
  statusEvents: MedicationStatusEvent[],
): Medication[] {
  return inactiveMedications.filter(
    (med) =>
      statusEvents.some((e) => e.medication_id === med.id) &&
      wasActiveOnDate(med.id, date, statusEvents),
  );
}

/**
 * Whether a medication's *current* schedule can be trusted to reflect
 * what applied on a past `date`. Editing a medication deletes and
 * re-inserts all of its medication_schedule_times, so every row's
 * created_at moves forward together — if the earliest one is after
 * `date`, the whole current schedule postdates that day and backfilling
 * against it would synthesize a phantom missed dose at the *new* time
 * alongside whatever was really logged at the old time. Interval-mode
 * medications have no per-time timestamp to check against (matching the
 * reference PHP app's own scope, which only checks fixed-time schedules)
 * — fails open there, same as when there's no schedule data at all.
 */
function scheduleValidForDate(med: Medication, date: string): boolean {
  if (med.schedule_mode !== "fixed_times") return true;
  const times = med.medication_schedule_times ?? [];
  if (times.length === 0) return true;
  const dateEnd = `${date}T23:59:59`;
  return times.every((t) => t.created_at <= dateEnd);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return localDateString(d);
}

/**
 * Re-runs missed-dose finalization for every date in [monthStart,
 * min(monthEnd, todayDate)] (future dates are skipped — there's nothing
 * to finalize yet; today is included so doses already past their grace
 * cutoff show up even if the user opens /calendar without ever visiting
 * the dashboard), so calendar days aren't permanently blank just because
 * nobody had the app open that day. Idempotent per date via
 * finalizeMissedDoses' ignoreDuplicates guard, so safe to re-run on every
 * month load. Returns whether anything was actually finalized, so the
 * caller can invalidate its queries only when there's something new to
 * fetch (same pattern as the dashboard's own finalize effect).
 *
 * `statusEvents` must cover both active and inactive medications: a
 * medication can be discontinued and later resumed, in which case it's
 * active *now* but wasn't active for every date in between, so
 * activeMedications can't be included unconditionally — each one is
 * checked against its own history the same way inactive medications are.
 */
export async function backfillMonth(
  monthStart: string,
  monthEnd: string,
  todayDate: string,
  activeMedications: Medication[],
  inactiveMedications: Medication[],
  groups: MedicationGroup[],
  groupMembers: Pick<MedicationGroupMember, "group_id" | "medication_id" | "quantity_per_dose">[],
  statusEvents: MedicationStatusEvent[],
  graceMinutes: number,
): Promise<boolean> {
  const lastBackfillDate = monthEnd < todayDate ? monthEnd : todayDate;
  if (lastBackfillDate < monthStart) return false;

  // The month's real logs, so each date's slots resolve against what was
  // actually logged and finalizeMissedDoses can cap synthesized misses at
  // the doses still unlogged (a group time edited after its members were
  // taken must not produce a phantom miss at the new time).
  const logsByDate = new Map<string, CalendarLogRow[]>();
  const allMedicationIds = [...activeMedications, ...inactiveMedications].map((m) => m.id);
  for (const log of await getCalendarLogs(monthStart, lastBackfillDate, allMedicationIds)) {
    const existing = logsByDate.get(log.scheduled_for_date) ?? [];
    existing.push(log);
    logsByDate.set(log.scheduled_for_date, existing);
  }

  let didFinalize = false;
  for (
    let date = monthStart;
    date <= lastBackfillDate;
    date = addDays(date, 1)
  ) {
    const medsForDate = [
      ...activeMedications.filter((med) => wasActiveOnDate(med.id, date, statusEvents)),
      ...historicallyActiveMedications(date, inactiveMedications, statusEvents),
    ].filter((med) => scheduleValidForDate(med, date));
    const dayLogs = logsByDate.get(date) ?? [];
    // ignoreDashboardVisibility: this feeds finalizeMissedDoses only (never
    // rendered), so a dashboard-hidden but adherence-tracked medication must
    // still get its missed doses backfilled — finalizeMissedDoses itself
    // already excludes PRN and non-adherence medications.
    const slots = generateDaySlots(date, medsForDate, groups, groupMembers, dayLogs, [], {
      ignoreDashboardVisibility: true,
    });
    const finalized = await finalizeMissedDoses(date, slots, graceMinutes, dayLogs);
    didFinalize ||= finalized;
  }
  return didFinalize;
}

export type CalendarDayColor = "future" | "missed" | "skipped" | "taken" | "empty";

/**
 * Day-cell color priority: future days are neutral regardless of data;
 * otherwise the day's worst outcome wins — any missed dose, then any
 * skipped dose, then all-taken. A day with nothing logged stays neutral.
 * Doses still upcoming have no dose_logs row yet, so they never count
 * against today.
 */
export function calendarDayColor(
  isFuture: boolean,
  marker: { taken: number; skipped: number; missed: number } | undefined,
): CalendarDayColor {
  if (isFuture) return "future";
  if (!marker) return "empty";
  if (marker.missed > 0) return "missed";
  if (marker.skipped > 0) return "skipped";
  if (marker.taken > 0) return "taken";
  return "empty";
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export interface MonthBounds {
  monthStart: string; // YYYY-MM-01
  monthEnd: string; // YYYY-MM-DD, the month's last day
  daysInMonth: number;
  firstDow: number; // 0 (Sun) .. 6 (Sat), weekday of the 1st
  prevMonth: string; // YYYY-MM
  nextMonth: string; // YYYY-MM
  label: string; // e.g. "August 2026"
}

/**
 * Local-time month arithmetic for the calendar grid — built from
 * Date's local-time constructor (never toISOString()) so it can't drift
 * a day near month boundaries the way UTC-based math would.
 */
export function monthBounds(month: string): MonthBounds {
  const [yearStr, monthStr] = month.split("-");
  const year = Number(yearStr);
  const monthIndex = Number(monthStr) - 1;

  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const firstDow = new Date(year, monthIndex, 1).getDay();
  const prevDate = new Date(year, monthIndex - 1, 1);
  const nextDate = new Date(year, monthIndex + 1, 1);

  return {
    monthStart: `${month}-01`,
    monthEnd: `${month}-${String(daysInMonth).padStart(2, "0")}`,
    daysInMonth,
    firstDow,
    prevMonth: `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}`,
    nextMonth: `${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, "0")}`,
    label: `${MONTH_NAMES[monthIndex]} ${year}`,
  };
}

export interface CalendarDaySlot {
  logId: string;
  medicationId: string;
  time: string; // "HH:MM"
  displayTime: string; // 12h
  status: DoseLogStatus;
  isLate: boolean;
  lateLabel: string | null;
  takenAt: string | null;
  painLevel: number | null;
  moodLevel: number | null;
  note: string;
  deductedQuantity: number | null;
}

export interface CalendarDayMedicationSummary {
  medicationId: string;
  name: string;
  dose: string | null;
  dose_amount: number | null;
  dose_unit: string | null;
  total: number;
  taken: number;
  late: number;
  skipped: number;
  missed: number;
  slots: CalendarDaySlot[];
}

export interface CalendarDayPendingMember {
  medicationId: string;
  name: string;
  dose: string | null;
  dose_amount: number | null;
  dose_unit: string | null;
  // Only set for ungrouped as-needed entries (pendingUngroupedAsNeeded).
  alreadyLogged?: boolean;
}

export interface CalendarDayGroupSummary {
  groupId: string;
  groupName: string;
  medications: CalendarDayMedicationSummary[];
  // as-needed members of this group with no dose_logs row on this date at
  // all (an as_needed dose is never auto-finalized as "missed" — see
  // finalizeMissedDoses — so it would otherwise be silently invisible here
  // once its required groupmates already have a logged/missed entry).
  pendingAsNeeded: CalendarDayPendingMember[];
}

// A schedule-driven occurrence for a date with no dose_logs to report on
// yet (a future date opened via the newly-clickable cells) — no
// taken/skipped/missed status exists, so this is deliberately a narrower
// shape than CalendarDayMedicationSummary rather than one padded with
// zeroed-out counts.
export interface CalendarDayPlannedSlot {
  medicationId: string;
  name: string;
  dose: string | null;
  dose_amount: number | null;
  dose_unit: string | null;
  scheduledTime: string; // "HH:MM"
  displayTime: string;
  isPrn: boolean;
}

export interface CalendarDayPlannedGroup {
  groupId: string;
  groupName: string;
  medications: CalendarDayPlannedSlot[];
}

export interface CalendarDayEndingMedication {
  medicationId: string;
  name: string;
  dose: string | null;
  dose_amount: number | null;
  dose_unit: string | null;
}

export interface CalendarDayDetail {
  date: string;
  dayName: string; // e.g. "Friday"
  displayDate: string; // e.g. "August 22, 2026"
  isFuture: boolean;
  // Raw recurring-schedule occurrence counts for this date, with no
  // adjustment for one-off skips or pauses — computed the same way for
  // past, today, and future dates via generateDaySlots. plannedNonRequired
  // reflects actual logged as-needed doses once any exist for the date
  // (past/today), since PRN dosing isn't itself schedule-driven; it falls
  // back to the schedule's own PRN-in-group occurrence count for dates
  // with nothing logged yet (typically 0 for a future date).
  plannedRequired: number;
  plannedNonRequired: number;
  // Medications whose end_date falls on this date (natural end-date
  // rollover only — never a separate inactive/discontinued flag).
  endingMedications: CalendarDayEndingMedication[];
  medications: CalendarDayMedicationSummary[]; // medications with no single shared group that day
  groups: CalendarDayGroupSummary[]; // medications sharing a group that day, nested under it
  // Eligible ungrouped as_needed medications for this date (listed on
  // future dates too, but never counted in the planned totals), with `alreadyLogged` set once they have any dose_logs row.
  // They never get a scheduled slot, so without this there'd be no way to
  // log them from the day detail — and as-needed meds can be taken more
  // than once a day, so they stay listed after the first dose.
  pendingUngroupedAsNeeded: CalendarDayPendingMember[];
  // Populated for a future date only: what the recurring schedule plans
  // to generate, since nothing has been logged yet to summarize instead.
  plannedMedications: CalendarDayPlannedSlot[];
  plannedGroups: CalendarDayPlannedGroup[];
}

/**
 * Groups a month's raw dose_logs into per-day, per-medication summaries
 * for the day-detail view — port of the reference PHP app's
 * $calendarDayData building loop in routes/calendar.php. Also clusters
 * medications sharing a group into `day.groups`, resolved the same way
 * generateDaySlots resolves group membership post-Part-1: via the FK on
 * the medication's own medication_schedule_times row for that reminder
 * time (`group_id`), never by comparing time-of-day strings.
 *
 * A medication only lands in `day.groups` when *every* dose it logged
 * that day resolves to the exact same group — a medication with a mix of
 * grouped and individual (or multiple different groups') doses the same
 * day is left in the flat `medications` list instead of guessing which
 * single group it "belongs to" for the day.
 *
 * Each resulting group is also annotated with `pendingAsNeeded`: any
 * as_needed member of that group (via `groupMembers`) that has no
 * dose_logs row at all on that date and was actually active/in-range on
 * that date (per `statusEvents` and its own start/end dates, the same
 * eligibility `backfillMonth` uses) — see `CalendarDayPendingMember`. A
 * group can owe a pending member even on a date where its only *other*
 * logged medication didn't cleanly bucket into that group (e.g. it also
 * logged an individual dose that day) — group candidacy for pending
 * purposes is tracked per logged slot, not just per finalized bucket.
 */
export function buildDayDetails(
  monthStart: string,
  monthEnd: string,
  todayDate: string,
  logs: CalendarLogRow[],
  graceMinutes: number,
  medications: Medication[],
  groups: MedicationGroup[],
  groupMembers: Pick<MedicationGroupMember, "group_id" | "medication_id" | "quantity_per_dose">[],
  statusEvents: MedicationStatusEvent[],
  // COMPLETE dose-change history for these medications (not date-bounded),
  // so past days show the dose that applied on them, not today's.
  doseChanges: MedicationDoseChange[] = [],
): Record<string, CalendarDayDetail> {
  const changesByMed = groupDoseChangesByMedication(doseChanges);
  const doseOn = <M extends { dose: string | null; dose_amount: number | null; dose_unit: string | null }>(
    medicationId: string,
    m: M,
    date: string,
  ): M => {
    const list = changesByMed.get(medicationId);
    return list ? doseAtDate(m, list, date) : m;
  };
  const groupIdByMedTime = new Map<string, string>();
  for (const med of medications) {
    for (const st of med.medication_schedule_times ?? []) {
      if (st.group_id) {
        groupIdByMedTime.set(`${med.id}|${st.reminder_time.slice(0, 5)}`, st.group_id);
      }
    }
  }
  const groupsById = new Map(groups.map((g) => [g.id, g]));
  const medsById = new Map(medications.map((m) => [m.id, m]));
  // Memberships of a deactivated group don't count: `groups` only holds
  // active groups, and generateDaySlots can't produce a slot for them.
  const groupedMedicationIds = new Set(
    groupMembers.filter((m) => groupsById.has(m.group_id)).map((m) => m.medication_id),
  );
  const memberIdsByGroup = new Map<string, string[]>();
  for (const member of groupMembers) {
    const existing = memberIdsByGroup.get(member.group_id) ?? [];
    existing.push(member.medication_id);
    memberIdsByGroup.set(member.group_id, existing);
  }

  const result: Record<string, CalendarDayDetail> = {};
  // Per date, per medication: every group_id (or null, for an individual
  // dose) its logged slots resolved to that day — used below to decide
  // whether the medication can be nested under one shared group.
  const groupIdsByDateAndMedication = new Map<string, Map<string, Set<string | null>>>();

  for (const log of logs) {
    const date = log.scheduled_for_date;
    let day = result[date];
    if (!day) {
      const d = new Date(`${date}T00:00:00`);
      day = {
        date,
        dayName: d.toLocaleDateString(undefined, { weekday: "long" }),
        displayDate: d.toLocaleDateString(undefined, {
          year: "numeric",
          month: "long",
          day: "numeric",
        }),
        isFuture: false,
        plannedRequired: 0,
        plannedNonRequired: 0,
        endingMedications: [],
        medications: [],
        groups: [],
        pendingUngroupedAsNeeded: [],
        plannedMedications: [],
        plannedGroups: [],
      };
      result[date] = day;
    }

    let med = day.medications.find((m) => m.medicationId === log.medication_id);
    if (!med) {
      const loggedDose = doseOn(log.medication_id, log.medications, log.scheduled_for_date);
      med = {
        medicationId: log.medication_id,
        name: log.medications.name,
        dose: loggedDose.dose,
        dose_amount: loggedDose.dose_amount,
        dose_unit: loggedDose.dose_unit,
        total: 0,
        taken: 0,
        late: 0,
        skipped: 0,
        missed: 0,
        slots: [],
      };
      day.medications.push(med);
    }

    const lateMin = minutesLate(log, graceMinutes);
    med.total++;
    if (log.status === "taken") {
      med.taken++;
      if (lateMin !== null) med.late++;
    } else if (log.status === "skipped") {
      med.skipped++;
    } else if (log.status === "missed") {
      med.missed++;
    }

    const time = log.scheduled_time.slice(0, 5);
    med.slots.push({
      logId: log.id,
      medicationId: log.medication_id,
      time,
      displayTime: to12h(time),
      status: log.status,
      isLate: lateMin !== null,
      lateLabel: lateMin !== null ? formatLate(lateMin) : null,
      takenAt: log.taken_at,
      painLevel: log.pain_level,
      moodLevel: log.mood_level,
      note: log.note,
      deductedQuantity: log.deducted_quantity,
    });

    const groupId = groupIdByMedTime.get(`${log.medication_id}|${time}`) ?? null;
    let byMedication = groupIdsByDateAndMedication.get(date);
    if (!byMedication) {
      byMedication = new Map();
      groupIdsByDateAndMedication.set(date, byMedication);
    }
    const ids = byMedication.get(log.medication_id) ?? new Set<string | null>();
    ids.add(groupId);
    byMedication.set(log.medication_id, ids);
  }

  for (const [date, day] of Object.entries(result)) {
    const byMedication = groupIdsByDateAndMedication.get(date) ?? new Map();
    // Every medication with *any* log that day, regardless of which group
    // bucket (if any) it ended up in — a grouped PRN logged at a custom
    // time that doesn't resolve to the group-owned schedule row still
    // counts as logged, and must not also show as pending.
    const loggedMedicationIds = new Set(byMedication.keys());
    // Every group any logged slot resolved to that day — broader than
    // groupBuckets' keys, since a medication with a mix of grouped and
    // individual doses that day is deliberately left out of groupBuckets
    // (see above) but its groupmates can still owe a pending member.
    const candidateGroupIds = new Set<string>();
    for (const ids of byMedication.values()) {
      for (const id of ids) {
        if (id) candidateGroupIds.add(id);
      }
    }

    const ungrouped: CalendarDayMedicationSummary[] = [];
    const groupBuckets = new Map<string, CalendarDayMedicationSummary[]>();

    for (const med of day.medications) {
      const ids = byMedication.get(med.medicationId) ?? new Set<string | null>();
      const groupId = ids.size === 1 ? [...ids][0] : null;
      if (groupId && groupsById.has(groupId)) {
        const bucket = groupBuckets.get(groupId) ?? [];
        bucket.push(med);
        groupBuckets.set(groupId, bucket);
      } else {
        ungrouped.push(med);
      }
    }

    function pendingAsNeededFor(groupId: string): CalendarDayPendingMember[] {
      return (memberIdsByGroup.get(groupId) ?? [])
        .filter((id) => !loggedMedicationIds.has(id))
        .map((id) => medsById.get(id))
        .filter((m): m is NonNullable<typeof m> => !!m && m.as_needed)
        .filter(
          (m) =>
            (!m.start_date || date >= m.start_date) &&
            (!m.end_date || date <= m.end_date) &&
            wasActiveOnDate(m.id, date, statusEvents),
        )
        .map((m) => ({
          medicationId: m.id,
          name: m.name,
          dose: m.dose,
          dose_amount: m.dose_amount,
          dose_unit: m.dose_unit,
        }));
    }

    day.medications = ungrouped;
    const groups: CalendarDayGroupSummary[] = [...groupBuckets.entries()].map(([groupId, meds]) => ({
      groupId,
      groupName: groupsById.get(groupId)!.name,
      medications: meds,
      pendingAsNeeded: pendingAsNeededFor(groupId),
    }));

    for (const groupId of candidateGroupIds) {
      if (groupBuckets.has(groupId) || !groupsById.has(groupId)) continue;
      const pendingAsNeeded = pendingAsNeededFor(groupId);
      if (pendingAsNeeded.length === 0) continue;
      groups.push({
        groupId,
        groupName: groupsById.get(groupId)!.name,
        medications: [],
        pendingAsNeeded,
      });
    }

    day.groups = groups;
  }

  // Ensure every date in the visible month has an entry — including future
  // ones, whose day-detail is driven entirely by the recurring schedule
  // since nothing has been logged yet — and annotate every date (past,
  // today, and future alike) with its planned required/non-required
  // counts and any medication ending that day.
  for (let date = monthStart; date <= monthEnd; date = addDays(date, 1)) {
    let day = result[date];
    if (!day) {
      const d = new Date(`${date}T00:00:00`);
      day = {
        date,
        dayName: d.toLocaleDateString(undefined, { weekday: "long" }),
        displayDate: d.toLocaleDateString(undefined, {
          year: "numeric",
          month: "long",
          day: "numeric",
        }),
        isFuture: false,
        plannedRequired: 0,
        plannedNonRequired: 0,
        endingMedications: [],
        medications: [],
        groups: [],
        pendingUngroupedAsNeeded: [],
        plannedMedications: [],
        plannedGroups: [],
      };
      result[date] = day;
    }

    const isFuture = date > todayDate;
    day.isFuture = isFuture;

    const loggedIds = new Set([
      ...day.medications.map((m) => m.medicationId),
      ...day.groups.flatMap((g) => g.medications.map((m) => m.medicationId)),
    ]);
    // Future dates have no status history to replay, so they take the
    // medication's current active state (same as medsForDate below).
    day.pendingUngroupedAsNeeded = medications
      .filter(
        (m) =>
          m.as_needed &&
          !groupedMedicationIds.has(m.id) &&
          (!m.start_date || date >= m.start_date) &&
          (!m.end_date || date <= m.end_date) &&
          date >= m.created_at.slice(0, 10) &&
          (isFuture ? m.active : wasActiveOnDate(m.id, date, statusEvents)),
      )
      .map((m) => {
        const dose = doseOn(m.id, m, date);
        return {
          medicationId: m.id,
          name: m.name,
          dose: dose.dose,
          dose_amount: dose.dose_amount,
          dose_unit: dose.dose_unit,
          alreadyLogged: loggedIds.has(m.id),
        };
      });

    // No adjustment for one-off skips or pauses per-date: a future date
    // takes the medication's current active state (there's no history yet
    // to replay), a past/today date replays status events the same way
    // backfillMonth does. A null start_date has no lower bound in
    // generateDaySlots, so it's floored at the medication's creation date
    // here — otherwise a medication created today would report planned
    // doses for every past date back to month zero.
    const medsForDate = (
      isFuture
        ? medications.filter((m) => m.active)
        : medications.filter((m) => wasActiveOnDate(m.id, date, statusEvents))
    ).filter(
      (m) => scheduleValidForDate(m, date) && date >= (m.start_date ?? m.created_at.slice(0, 10)),
    );

    const slots = generateDaySlots(date, medsForDate, groups, groupMembers, [], [], {
      ignoreDashboardVisibility: true,
    });
    const requiredSlots = slots.filter((s) => !s.isPrn);
    const prnSlots = slots.filter((s) => s.isPrn);

    // Both counts are actual logged totals for the date, topped up with
    // any still-unlogged occurrence per medication — never the current
    // schedule's raw projection alone for a date with logs, and never
    // matched by exact scheduled-time string (medication_schedule_times
    // get deleted and reinserted on every edit, so a dose logged under a
    // medication's *old* time would no longer match a slot generated from
    // its *new* time and get double-counted as "still unlogged" on top of
    // the dose that's already counted). Instead, per medication, the
    // top-up is `max(0, currently-scheduled slot count − already-logged
    // count)` — count-based, not keyed by time — so a same-day schedule
    // edit can't inflate the total, while a medication with more than one
    // required slot a day (e.g. twice-daily) still keeps its still-
    // unlogged evening slot planned after only its morning dose is
    // logged.
    //
    // Known limitation: because the top-up is a per-medication count, not
    // matched to which slot is actually still open, a dose logged off-
    // schedule (LogPastDoseModal's "Log at a custom time instead", which
    // doesn't require picking one of the remaining unlogged slots) can
    // make this display total read as fully accounted for while a real
    // slot for that medication is still unlogged. This is purely a
    // cosmetic total (Req X / Non-req Y in MonthGrid/DayDetailDialog) —
    // actual dose status/reminders are driven by each slot's own status,
    // not by this aggregate — and disambiguating would require matching
    // logs to slots by scheduled time again, reintroducing the stale-
    // time-string bug this count-based approach was written to avoid.
    const sumTotals = (meds: CalendarDayMedicationSummary[], asNeeded: boolean) =>
      meds.reduce(
        (n, m) => n + ((medsById.get(m.medicationId)?.as_needed ?? false) === asNeeded ? m.total : 0),
        0,
      );
    const loggedRequired =
      sumTotals(day.medications, false) + day.groups.reduce((n, g) => n + sumTotals(g.medications, false), 0);
    const loggedNonRequired =
      sumTotals(day.medications, true) + day.groups.reduce((n, g) => n + sumTotals(g.medications, true), 0);
    const loggedCountsByMed = new Map<string, number>();
    for (const m of [...day.medications, ...day.groups.flatMap((g) => g.medications)]) {
      loggedCountsByMed.set(m.medicationId, m.total);
    }
    const unloggedCountFor = (slotsForMetric: typeof requiredSlots) => {
      const scheduledCountsByMed = new Map<string, number>();
      for (const s of slotsForMetric) {
        scheduledCountsByMed.set(s.medicationId, (scheduledCountsByMed.get(s.medicationId) ?? 0) + 1);
      }
      let total = 0;
      for (const [medicationId, scheduledCount] of scheduledCountsByMed) {
        const loggedCount = loggedCountsByMed.get(medicationId) ?? 0;
        total += Math.max(0, scheduledCount - loggedCount);
      }
      return total;
    };
    day.plannedRequired = loggedRequired + unloggedCountFor(requiredSlots);
    day.plannedNonRequired = loggedNonRequired + unloggedCountFor(prnSlots);

    day.endingMedications = medications
      .filter((m) => m.end_date === date)
      .map((m) => {
        const dose = doseOn(m.id, m, date);
        return {
          medicationId: m.id,
          name: m.name,
          dose: dose.dose,
          dose_amount: dose.dose_amount,
          dose_unit: dose.dose_unit,
        };
      });

    // Future dates plan every slot. Today plans only what's still
    // unlogged — per medication, the earliest slots are treated as already
    // covered by its logged doses (count-based, like the totals above) — so
    // the detail lists the whole day's schedule and shrinks as doses land.
    if (isFuture || date === todayDate) {
      const ungroupedPlanned: CalendarDayPlannedSlot[] = [];
      const byGroup = new Map<string, CalendarDayPlannedSlot[]>();
      const orderedSlots = [...slots].sort((a, b) => a.scheduledTime.localeCompare(b.scheduledTime));
      // Slots already covered by a logged dose (today only). Logs are
      // matched to a slot with the same time first; any log whose time no
      // longer exists in the schedule (e.g. edited since) falls back to
      // covering the earliest remaining slot, count-based as above.
      const covered = new Set<(typeof orderedSlots)[number]>();
      if (!isFuture) {
        const loggedTimesByMed = new Map<string, string[]>();
        for (const m of [...day.medications, ...day.groups.flatMap((g) => g.medications)]) {
          loggedTimesByMed.set(m.medicationId, m.slots.map((s) => s.time));
        }
        for (const [medicationId, times] of loggedTimesByMed) {
          const medSlots = orderedSlots.filter((s) => s.medicationId === medicationId);
          let unmatched = 0;
          for (const time of times) {
            const match = medSlots.find((s) => !covered.has(s) && s.scheduledTime === time);
            if (match) covered.add(match);
            else unmatched++;
          }
          for (const s of medSlots) {
            if (unmatched === 0) break;
            if (!covered.has(s)) {
              covered.add(s);
              unmatched--;
            }
          }
        }
      }
      // Group as-needed members with no log are already listed (with a
      // Log dose action) via pendingAsNeeded.
      const pendingGroupPrnIds = new Set(
        isFuture ? [] : day.groups.flatMap((g) => g.pendingAsNeeded.map((p) => p.medicationId)),
      );
      for (const slot of orderedSlots) {
        if (covered.has(slot)) continue;
        if (slot.isPrn && pendingGroupPrnIds.has(slot.medicationId)) continue;
        const planned: CalendarDayPlannedSlot = {
          medicationId: slot.medicationId,
          name: slot.medicationName,
          dose: slot.dose,
          dose_amount: medsById.get(slot.medicationId)?.dose_amount ?? null,
          dose_unit: medsById.get(slot.medicationId)?.dose_unit ?? null,
          scheduledTime: slot.scheduledTime,
          displayTime: to12h(slot.scheduledTime),
          isPrn: slot.isPrn,
        };
        if (slot.groupId) {
          const bucket = byGroup.get(slot.groupId) ?? [];
          bucket.push(planned);
          byGroup.set(slot.groupId, bucket);
        } else {
          ungroupedPlanned.push(planned);
        }
      }
      day.plannedMedications = ungroupedPlanned;
      day.plannedGroups = [...byGroup.entries()].map(([groupId, meds]) => ({
        groupId,
        groupName: groupsById.get(groupId)?.name ?? "",
        medications: meds,
      }));
    }
  }

  return result;
}

export interface CalendarDayStats {
  taken: number; // includes late doses — a late dose is still taken
  late: number;
  skipped: number;
  missed: number;
}

function allSlots(day: CalendarDayDetail): { medicationId: string; slot: CalendarDaySlot }[] {
  return [...day.medications, ...day.groups.flatMap((g) => g.medications)].flatMap((med) =>
    med.slots.map((slot) => ({ medicationId: med.medicationId, slot })),
  );
}

/**
 * Per-day outcome counts from the same day-detail data the popup uses, so
 * the grid's L badge, the popup labels, and the month summary can't
 * disagree. `asNeededIds` (PRN medications) are left out unless
 * `includeAsNeeded` is set; the grid badges include them (matching the
 * T/S/M markers), the adherence summary doesn't.
 */
export function summarizeDay(
  day: CalendarDayDetail,
  asNeededIds: ReadonlySet<string>,
  includeAsNeeded: boolean,
): CalendarDayStats {
  const stats: CalendarDayStats = { taken: 0, late: 0, skipped: 0, missed: 0 };
  for (const { medicationId, slot } of allSlots(day)) {
    if (!includeAsNeeded && asNeededIds.has(medicationId)) continue;
    if (slot.status === "taken") {
      stats.taken++;
      if (slot.isLate) stats.late++;
    } else if (slot.status === "skipped") stats.skipped++;
    else if (slot.status === "missed") stats.missed++;
  }
  return stats;
}

export interface CalendarMonthSummary extends CalendarDayStats {
  required: number; // resolved required doses (taken + skipped + missed) up to today
  adherencePct: number | null; // null when nothing is resolved yet
}

/**
 * Month totals for days up to and including `todayDate` (local
 * YYYY-MM-DD strings, compared lexicographically). Future days are
 * ignored and doses still pending have no log row, so neither can lower
 * adherence. Same formula as computeAdherence: taken / resolved required.
 */
export function summarizeMonth(
  dayDetails: Record<string, CalendarDayDetail>,
  todayDate: string,
  asNeededIds: ReadonlySet<string>,
): CalendarMonthSummary {
  const total: CalendarDayStats = { taken: 0, late: 0, skipped: 0, missed: 0 };
  for (const [date, day] of Object.entries(dayDetails)) {
    if (date > todayDate) continue;
    const s = summarizeDay(day, asNeededIds, false);
    total.taken += s.taken;
    total.late += s.late;
    total.skipped += s.skipped;
    total.missed += s.missed;
  }
  const required = total.taken + total.skipped + total.missed;
  return {
    ...total,
    required,
    adherencePct: required === 0 ? null : Math.round((total.taken / required) * 100),
  };
}
