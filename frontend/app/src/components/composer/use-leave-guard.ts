import { useState } from "react";
import type { WorkspaceView } from "@/lib/navigation";

type Navigate = (view: WorkspaceView, options?: { search?: string }) => void;

export function useLeaveGuard({
  onNavigate,
  blocked,
  saveDraft,
}: {
  onNavigate: Navigate | undefined;
  blocked: boolean;
  saveDraft: () => Promise<boolean>;
}) {
  const [pending, setPending] = useState<Parameters<Navigate> | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const proceed = () => {
    if (!pending) return;
    setPending(null);
    onNavigate?.(...pending);
  };

  const requestNavigate: Navigate = (view, options) => {
    if (!onNavigate) return;
    if (blocked) {
      setPending([view, options]);
      return;
    }
    onNavigate(view, options);
  };

  const saveAndProceed = async () => {
    if (isSaving) return;
    setIsSaving(true);
    const saved = await saveDraft();
    setIsSaving(false);
    if (saved) proceed();
    else setPending(null);
  };

  return {
    isOpen: pending !== null,
    isSaving,
    requestNavigate,
    proceed,
    saveAndProceed,
    cancel: () => {
      if (!isSaving) setPending(null);
    },
  };
}
export type LeaveGuard = ReturnType<typeof useLeaveGuard>;
