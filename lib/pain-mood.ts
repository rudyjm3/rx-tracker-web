import { localDateString } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { getCurrentUserId } from "@/lib/medications";
import { getSetting, setSetting } from "@/lib/app-settings";
import type { MoodChartScheme } from "@/lib/app-settings";
import type {
  DoseLog,
  Medication,
  MoodTag,
  PainMoodLogType,
  StandalonePainMoodLog,
} from "@/lib/types/medications";

export type WellbeingMetric = "pain" | "mood";

export function medicationTracksPain(
  medication: Pick<Medication, "feedback_type">,
): boolean {
  return medication.feedback_type === "pain" || medication.feedback_type === "both";
}

export function medicationTracksMood(
  medication: Pick<Medication, "feedback_type">,
): boolean {
  return medication.feedback_type === "mood" || medication.feedback_type === "both";
}

export function medicationTracksMetric(
  metric: WellbeingMetric,
  medication: Pick<Medication, "feedback_type">,
): boolean {
  return metric === "pain" ? medicationTracksPain(medication) : medicationTracksMood(medication);
}

// 3 severity bands (the reference PHP app's charts use 4 — this brand's
// tokens only have success/warning/danger). Mood is inverted from pain:
// a low mood score is the bad end, a low pain score is the good end.
// `scheme` is the reference app's "Teal mood chart" setting — mood-only
// (pain always uses the classic bands, matching the reference, which
// never offers the toggle for pain charts).
export function levelColor(
  metric: WellbeingMetric,
  level: number,
  scheme: MoodChartScheme = "classic",
): string {
  const rounded = Math.round(level);
  if (metric === "pain") {
    if (rounded <= 3) return "var(--color-status-success)";
    if (rounded <= 6) return "var(--color-status-warning)";
    return "var(--color-status-danger)";
  }
  if (scheme === "teal") {
    // Lighter teal = lower mood, darker teal = higher mood.
    if (rounded <= 3) return "#a8dce4";
    if (rounded <= 6) return "#4bb8c9";
    return "#028aa9";
  }
  if (rounded <= 3) return "var(--color-status-danger)";
  if (rounded <= 6) return "var(--color-status-warning)";
  return "var(--color-status-success)";
}

// ── Standalone pain/mood logs ───────────────────────────────────────

export async function getStandaloneLogs(
  medicationId: string | null,
  startDate: string,
  endDate: string,
  profileId?: string | null,
): Promise<StandalonePainMoodLog[]> {
  const supabase = createClient();
  const until = new Date(endDate + "T00:00:00");
  until.setDate(until.getDate() + 1);
  let query = supabase
    .from("standalone_pain_mood_logs")
    .select("*")
    .gte("logged_at", new Date(startDate + "T00:00:00").toISOString())
    .lt("logged_at", until.toISOString());
  query = medicationId === null
    ? query.is("medication_id", null)
    : query.eq("medication_id", medicationId);
  // Only meaningful for the "Independent" (medicationId null) case — a
  // medication-linked entry is already scoped via medication_id, which
  // itself belongs to exactly one profile.
  if (medicationId === null && profileId !== undefined) {
    query = profileId === null ? query.is("profile_id", null) : query.eq("profile_id", profileId);
  }
  const { data, error } = await query;
  if (error) throw error;
  return data as StandalonePainMoodLog[];
}

export interface CreateStandaloneLogInput {
  medicationId: string | null;
  logType: PainMoodLogType;
  painLevel?: number | null;
  moodLevel?: number | null;
  note?: string;
  tags?: string;
  loggedAt?: string;
  profileId?: string | null;
}

export async function createStandaloneLog(input: CreateStandaloneLogInput): Promise<void> {
  const supabase = createClient();
  const userId = await getCurrentUserId();
  const { error } = await supabase.from("standalone_pain_mood_logs").insert({
    user_id: userId,
    medication_id: input.medicationId,
    profile_id: input.profileId ?? null,
    log_type: input.logType,
    pain_level: input.painLevel ?? null,
    mood_level: input.moodLevel ?? null,
    note: input.note ?? "",
    tags: input.tags ?? "",
    logged_at: input.loggedAt ?? new Date().toISOString(),
  });
  if (error) throw error;
}

export interface UpdateStandaloneLogInput {
  medicationId: string | null;
  painLevel?: number | null;
  moodLevel?: number | null;
  note?: string;
  tags?: string;
  loggedAt?: string;
}

export async function updateStandaloneLog(
  id: string,
  input: UpdateStandaloneLogInput,
): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase
    .from("standalone_pain_mood_logs")
    .update({
      medication_id: input.medicationId,
      pain_level: input.painLevel ?? null,
      mood_level: input.moodLevel ?? null,
      note: input.note ?? "",
      tags: input.tags ?? "",
      updated_at: new Date().toISOString(),
      ...(input.loggedAt ? { logged_at: input.loggedAt } : {}),
    })
    .eq("id", id);
  if (error) throw error;
}

export async function deleteStandaloneLog(id: string): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase.from("standalone_pain_mood_logs").delete().eq("id", id);
  if (error) throw error;
}

// ── Mood tags ────────────────────────────────────────────────────────

const MOOD_TAGS_SEEDED_KEY = "mood_tags_seeded";

// Same predefined tag set as the original PHP app's SchemaInstaller
// (mirrors mood-tags-seeded one-time seeding, gated by an app_settings
// flag so re-fetching never re-adds tags a user has since deleted).
const PREDEFINED_MOOD_TAGS = [
  "Annoyed", "Anxious", "Bored", "Calm", "Excited", "Grateful",
  "Happy", "In Love", "Indifferent", "Lonely", "Productive", "Sad",
  "Stressed", "Tired", "Angry", "Scared",
];

async function seedMoodTagsIfNeeded(): Promise<void> {
  const seeded = await getSetting(MOOD_TAGS_SEEDED_KEY);
  if (seeded) return;

  const supabase = createClient();
  const userId = await getCurrentUserId();
  const results = await Promise.all(
    PREDEFINED_MOOD_TAGS.map((name, i) =>
      supabase
        .from("mood_tags")
        .insert({ user_id: userId, name, always_show: true, sort_order: i }),
    ),
  );
  // Supabase resolves (rather than rejects) with an `error` on failure, so a
  // failed insert wouldn't otherwise surface here. Unique-constraint
  // collisions (code 23505 — the tag already exists for this user, e.g. a
  // retry after a partial seed) are expected and fine to ignore; any other
  // error means the tag list may be incomplete, so don't mark it seeded and
  // let the next call retry.
  const hasUnexpectedError = results.some(
    ({ error }) => error && error.code !== "23505",
  );
  if (hasUnexpectedError) return;
  await setSetting(MOOD_TAGS_SEEDED_KEY, "1");
}

export async function getMoodTags(): Promise<MoodTag[]> {
  await seedMoodTagsIfNeeded();
  const supabase = createClient();
  const { data, error } = await supabase
    .from("mood_tags")
    .select("*")
    .order("sort_order");
  if (error) throw error;
  return data as MoodTag[];
}

// Standalone logs serialize a mood entry's tags as a comma-joined
// string (see createStandaloneLog/mapStandaloneLogToPoint), so a comma
// inside a tag's own name would split it into two tags on the way back
// out. Reject it here rather than at serialization time, since that's
// the only point a tag name is ever actually chosen.
function assertValidTagName(name: string): void {
  if (name.includes(",")) {
    throw new Error("Tag names can't contain commas.");
  }
}

export async function createMoodTag(name: string, alwaysShow = true): Promise<MoodTag> {
  assertValidTagName(name);
  const supabase = createClient();
  const userId = await getCurrentUserId();
  const { data, error } = await supabase
    .from("mood_tags")
    .insert({ user_id: userId, name, always_show: alwaysShow })
    .select()
    .single();
  if (error) throw error;
  return data as MoodTag;
}

export async function renameMoodTag(id: string, name: string): Promise<void> {
  assertValidTagName(name);
  const supabase = createClient();
  const { error } = await supabase.from("mood_tags").update({ name }).eq("id", id);
  if (error) throw error;
}

export async function deleteMoodTag(id: string): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase.from("mood_tags").delete().eq("id", id);
  if (error) throw error;
}

export async function setMoodTagAlwaysShow(id: string, alwaysShow: boolean): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase
    .from("mood_tags")
    .update({ always_show: alwaysShow })
    .eq("id", id);
  if (error) throw error;
}

// ── Merged trend/history (dose_logs + standalone_pain_mood_logs) ───

export interface TrendPoint {
  id: string;
  date: string; // "YYYY-MM-DD"
  time: string; // "HH:MM"
  level: number;
  source: "dose" | "standalone";
  note: string;
  tags: string[];
  editedAt: string | null;
}

function levelColumn(metric: WellbeingMetric): "pain_level" | "mood_level" {
  return metric === "pain" ? "pain_level" : "mood_level";
}

type DoseLogRow = Pick<
  DoseLog,
  | "id"
  | "scheduled_for_date"
  | "scheduled_time"
  | "pain_level"
  | "mood_level"
  | "note"
  | "feedback_edited_at"
>;

function mapDoseLogToPoint(row: DoseLogRow, metric: WellbeingMetric): TrendPoint {
  return {
    id: row.id,
    date: row.scheduled_for_date,
    time: row.scheduled_time.slice(0, 5),
    level: (metric === "pain" ? row.pain_level : row.mood_level) as number,
    source: "dose",
    note: row.note,
    tags: [],
    editedAt: row.feedback_edited_at,
  };
}

function mapStandaloneLogToPoint(
  log: StandalonePainMoodLog,
  col: "pain_level" | "mood_level",
): TrendPoint {
  const stamp = new Date(log.logged_at);
  const date = localDateString(stamp);
  const time = stamp.toTimeString();
  return {
    id: log.id,
    date,
    time: (time ?? "00:00").slice(0, 5),
    level: log[col] as number,
    source: "standalone",
    note: log.note,
    tags: log.tags ? log.tags.split(",").filter(Boolean) : [],
    editedAt: log.updated_at,
  };
}

async function getDoseTrendPoints(
  metric: WellbeingMetric,
  medicationId: string,
  startDate: string,
  endDate: string,
): Promise<TrendPoint[]> {
  const supabase = createClient();
  const col = levelColumn(metric);
  const { data, error } = await supabase
    .from("dose_logs")
    .select("id, scheduled_for_date, scheduled_time, pain_level, mood_level, note, feedback_edited_at")
    .eq("medication_id", medicationId)
    .not(col, "is", null)
    .gte("scheduled_for_date", startDate)
    .lte("scheduled_for_date", endDate);
  if (error) throw error;
  return (data as DoseLogRow[]).map((row) => mapDoseLogToPoint(row, metric));
}

async function getStandaloneTrendPoints(
  metric: WellbeingMetric,
  medicationId: string | null,
  startDate: string,
  endDate: string,
  profileId?: string | null,
): Promise<TrendPoint[]> {
  const logs = await getStandaloneLogs(medicationId, startDate, endDate, profileId);
  const col = levelColumn(metric);
  return logs.filter((log) => log[col] !== null).map((log) => mapStandaloneLogToPoint(log, col));
}

// Unbounded-by-date variants for getHistory(): fetch the most recent
// `limit` entries directly via ORDER BY + LIMIT at the query level,
// rather than a fixed lookback window that would silently go blank for
// a user whose most recent entry is older than that window.
async function getDoseHistoryPoints(
  metric: WellbeingMetric,
  medicationId: string,
  limit: number,
): Promise<TrendPoint[]> {
  const supabase = createClient();
  const col = levelColumn(metric);
  const { data, error } = await supabase
    .from("dose_logs")
    .select("id, scheduled_for_date, scheduled_time, pain_level, mood_level, note, feedback_edited_at")
    .eq("medication_id", medicationId)
    .not(col, "is", null)
    .order("scheduled_for_date", { ascending: false })
    .order("scheduled_time", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data as DoseLogRow[]).map((row) => mapDoseLogToPoint(row, metric));
}

async function getStandaloneHistoryPoints(
  metric: WellbeingMetric,
  medicationId: string | null,
  limit: number,
  profileId?: string | null,
): Promise<TrendPoint[]> {
  const supabase = createClient();
  const col = levelColumn(metric);
  let query = supabase
    .from("standalone_pain_mood_logs")
    .select("*")
    .not(col, "is", null)
    .order("logged_at", { ascending: false })
    .limit(limit);
  query = medicationId === null
    ? query.is("medication_id", null)
    : query.eq("medication_id", medicationId);
  if (medicationId === null && profileId !== undefined) {
    query = profileId === null ? query.is("profile_id", null) : query.eq("profile_id", profileId);
  }
  const { data, error } = await query;
  if (error) throw error;
  return (data as StandalonePainMoodLog[]).map((log) => mapStandaloneLogToPoint(log, col));
}

function sortTrendPoints(points: TrendPoint[], order: "asc" | "desc"): TrendPoint[] {
  const sorted = [...points].sort((a, b) => {
    const cmp = `${a.date}T${a.time}`.localeCompare(`${b.date}T${b.time}`);
    return order === "asc" ? cmp : -cmp;
  });
  return sorted;
}

/**
 * Merges dose-linked and standalone entries for a metric into one
 * chronological series — mirrors the reference PHP app's
 * AdherenceRepository::painLevelTrendForRange/moodLevelTrendForRange,
 * which combine doseRowsForRange + standaloneRowsForRange the same way.
 * medicationId === null means "Independent" (standalone-only, no
 * medication link — dose_logs entries are never independent of one).
 */
export async function getTrend(
  metric: WellbeingMetric,
  medicationId: string | null,
  startDate: string,
  endDate: string,
  profileId?: string | null,
): Promise<TrendPoint[]> {
  const [dosePoints, standalonePoints] = await Promise.all([
    medicationId !== null
      ? getDoseTrendPoints(metric, medicationId, startDate, endDate)
      : Promise.resolve([]),
    getStandaloneTrendPoints(metric, medicationId, startDate, endDate, profileId),
  ]);
  return sortTrendPoints([...dosePoints, ...standalonePoints], "asc");
}

export async function getHistory(
  metric: WellbeingMetric,
  medicationId: string | null,
  limit = 50,
  profileId?: string | null,
): Promise<TrendPoint[]> {
  const [dosePoints, standalonePoints] = await Promise.all([
    medicationId !== null
      ? getDoseHistoryPoints(metric, medicationId, limit)
      : Promise.resolve([]),
    getStandaloneHistoryPoints(metric, medicationId, limit, profileId),
  ]);
  return sortTrendPoints([...dosePoints, ...standalonePoints], "desc").slice(0, limit);
}

export interface DailyAverage {
  date: string;
  level: number;
  // True when at least one of the day's entries was a standalone log
  // (vs. attached to a dose) — the export report renders that day's
  // chart dot hollow to flag it, matching the reference PHP report's
  // convention.
  hasStandalone: boolean;
}

/**
 * Groups trend points into one averaged level per date, sorted
 * chronologically — the multi-day view's data shape for both
 * TrendChart (interactive) and the export report's static
 * ReportTrendChart, which both plot one point per day rather than
 * every individual entry.
 */
export function groupDailyAverages(points: TrendPoint[]): DailyAverage[] {
  const byDate = new Map<string, { sum: number; count: number; hasStandalone: boolean }>();
  for (const p of points) {
    const acc = byDate.get(p.date) ?? { sum: 0, count: 0, hasStandalone: false };
    acc.sum += p.level;
    acc.count += 1;
    if (p.source === "standalone") acc.hasStandalone = true;
    byDate.set(p.date, acc);
  }
  return Array.from(byDate.entries())
    .map(([date, { sum, count, hasStandalone }]) => ({ date, level: sum / count, hasStandalone }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
