"use client";

import { createContext, useContext, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AllergyForm } from "@/components/profile/AllergyPanel";
import { useActiveProfile } from "@/components/layout/ActiveProfileProvider";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { ALLERGY_LIST_TITLE, getAllergyCatalog, getProfileAllergies } from "@/lib/allergies";
import { removePendingReaction, type PendingReaction } from "@/lib/pending-reactions";

// Opens the "Allergies and Adverse Reactions" form over whatever page the user
// is on, filled in for a medication they just stopped. Mounted at the root so
// it survives the discontinued medication's card leaving the list.
const ReactionFormContext = createContext<{
  openReactionForm: (item: PendingReaction) => void;
} | null>(null);

export function ReactionFormProvider({ children }: { children: React.ReactNode }) {
  const [item, setItem] = useState<PendingReaction | null>(null);

  return (
    <ReactionFormContext.Provider value={{ openReactionForm: setItem }}>
      {children}
      <Dialog open={item !== null} onOpenChange={(open) => !open && setItem(null)}>
        {item && <ReactionDialog key={item.medicationId} item={item} onClose={() => setItem(null)} />}
      </Dialog>
    </ReactionFormContext.Provider>
  );
}

function ReactionDialog({ item, onClose }: { item: PendingReaction; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { familyProfiles } = useActiveProfile();
  const member = familyProfiles.find((p) => p.id === item.profileId);
  const catalogQuery = useQuery({ queryKey: ["allergy-catalog"], queryFn: getAllergyCatalog });
  const allergiesQuery = useQuery({
    queryKey: ["profile-allergies", item.profileId],
    queryFn: () => getProfileAllergies(item.profileId),
  });

  // Already listed: edit that entry, since a second one would be rejected.
  const existing =
    allergiesQuery.data?.find((a) => a.name.toLowerCase() === item.medicationName.trim().toLowerCase()) ?? null;

  async function handleSaved() {
    queryClient.invalidateQueries({ queryKey: ["profile-allergies", item.profileId] });
    queryClient.invalidateQueries({ queryKey: ["allergy-catalog"] });
    onClose();
    toast.success(`${item.medicationName} saved to ${ALLERGY_LIST_TITLE}`);
    try {
      await removePendingReaction(item.medicationId);
    } catch {
      // The entry is saved; the reminder can still be dismissed by hand.
    }
    queryClient.invalidateQueries({ queryKey: ["pending-reactions"] });
  }

  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>
          {ALLERGY_LIST_TITLE}
          {member ? ` — ${member.display_name}` : ""}
        </DialogTitle>
      </DialogHeader>
      {allergiesQuery.isError ? (
        <p className="text-sm text-status-danger">Couldn&apos;t load the list. Try again from notifications.</p>
      ) : !allergiesQuery.data || catalogQuery.isLoading ? (
        <p className="text-sm text-brand-text-muted">Loading…</p>
      ) : (
        <>
          {existing && (
            <p className="mb-3 text-sm text-brand-text-muted">
              {existing.name} is already on this list. Update it below.
            </p>
          )}
          <AllergyForm
            profileId={item.profileId}
            existing={existing}
            catalog={catalogQuery.data ?? []}
            prefill={{ medicationName: item.medicationName, allergyType: item.allergyType }}
            onSaved={() => void handleSaved()}
            onCancel={onClose}
          />
        </>
      )}
    </DialogContent>
  );
}

export function useReactionForm() {
  const context = useContext(ReactionFormContext);
  if (!context) throw new Error("useReactionForm must be used within a ReactionFormProvider");
  return context;
}
