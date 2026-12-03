import { useCallback, useRef, useState } from "react";

export function useDraftStatus() {
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const dirtyRef = useRef(false);
  const markDirty = useCallback(() => {
    dirtyRef.current = true;
    setIsDirty(true);
  }, []);
  const markClean = useCallback((at: string | null) => {
    dirtyRef.current = false;
    setIsDirty(false);
    setSavedAt(at);
  }, []);
  return { savedAt, isDirty, dirtyRef, markDirty, markClean };
}
