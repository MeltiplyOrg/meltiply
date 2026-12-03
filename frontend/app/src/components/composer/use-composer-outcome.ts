import { useCallback, useEffect, useRef, useState } from "react";
import type { ProfileCopy, ProfileCopyProgress } from "./profile-copies";

export function useComposerOutcome(composerIdentity: string) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [profileProgress, setProfileProgress] = useState<ProfileCopyProgress[]>([]);
  const profileCopiesRef = useRef(new Map<string, ProfileCopy>());
  const batchAbortRef = useRef<AbortController | null>(null);
  const [previousIdentity, setPreviousIdentity] = useState(composerIdentity);
  if (previousIdentity !== composerIdentity) {
    setPreviousIdentity(composerIdentity);
    setProfileProgress([]);
  }
  useEffect(() => () => batchAbortRef.current?.abort(), []);
  const reset = useCallback(() => {
    batchAbortRef.current?.abort();
    profileCopiesRef.current.clear();
    setErrorMessage(null);
    setValidationErrors([]);
  }, []);
  return {
    isSubmitting,
    setIsSubmitting,
    errorMessage,
    setErrorMessage,
    validationErrors,
    setValidationErrors,
    profileProgress,
    setProfileProgress,
    profileCopiesRef,
    batchAbortRef,
    reset,
  };
}
