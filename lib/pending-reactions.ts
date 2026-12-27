import { createClient } from "@/lib/supabase/client";
import { getCurrentUserId } from "@/lib/medications";
import { setSetting } from "@/lib/app-settings";
import type { AllergyType } from "@/lib/types/profile";

// "Add this to Allergies and Adverse Reactions" reminders, left behind when a
// medication is discontinued because of a reaction. Stored one row per
// medication in app_settings, so they follow the account across devices
// without a schema change.
// Keep the key and value shape in sync with rx-tracker-app.

const PREFIX = "pending_reaction:";

export interface PendingReaction {
  medicationId: string;
  medicationName: string;
  /** null = the account owner. */
  profileId: string | null;
  allergyType: AllergyType;
}

export async function getPendingReactions(): Promise<PendingReaction[]> {
  const supabase = createClient();
  const userId = await getCurrentUserId();
  const { data, error } = await supabase
    .from("app_settings")
    .select("setting_value")
    .eq("user_id", userId)
    .like("setting_key", "pending\\_reaction:%")
    .order("updated_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).flatMap((row) => {
    try {
      const item = JSON.parse(row.setting_value as string) as PendingReaction;
      return item.medicationId && item.medicationName ? [item] : [];
    } catch {
      return [];
    }
  });
}

export async function savePendingReaction(item: PendingReaction): Promise<void> {
  await setSetting(`${PREFIX}${item.medicationId}`, JSON.stringify(item));
}

export async function removePendingReaction(medicationId: string): Promise<void> {
  const supabase = createClient();
  const userId = await getCurrentUserId();
  const { error } = await supabase
    .from("app_settings")
    .delete()
    .eq("user_id", userId)
    .eq("setting_key", `${PREFIX}${medicationId}`);
  if (error) throw error;
}
