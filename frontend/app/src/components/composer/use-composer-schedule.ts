import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSessionScope } from "@/hooks/use-session-scope";
import { instantToWallClock, wallClockToInstant } from "@/lib/publishing-preferences";
import { useQueues } from "@/lib/queries";
import type { PublishMode } from "./composer-content";

function initialScheduleDate(initialDate: Date | string | undefined): string {
  const seeded = initialDate
    ? instantToWallClock(initialDate, Intl.DateTimeFormat().resolvedOptions().timeZone)
    : "";
  if (seeded) return seeded;
  const fallback = new Date(Date.now() + 1000 * 60 * 60 * 2);
  fallback.setMinutes(fallback.getMinutes() - fallback.getTimezoneOffset());
  return fallback.toISOString().slice(0, 16);
}

function useScheduleDate(
  initialDate: Date | string | undefined,
  initialPostId: string | undefined,
  timeZone: string,
) {
  const [scheduleDate, setScheduleDate] = useState(() => initialScheduleDate(initialDate));
  const touchedRef = useRef(false);
  const [browserTimeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const timeZoneRef = useRef(browserTimeZone);

  useEffect(() => {
    if (!initialDate || initialPostId || touchedRef.current) return;
    timeZoneRef.current = timeZone;
    setScheduleDate(instantToWallClock(initialDate, timeZone));
  }, [initialDate, initialPostId, timeZone]);

  useEffect(() => {
    const previous = timeZoneRef.current;
    if (previous === timeZone) return;
    timeZoneRef.current = timeZone;
    if (touchedRef.current) return;
    const instant = wallClockToInstant(scheduleDate, previous);
    if (instant) setScheduleDate(instantToWallClock(instant, timeZone, false));
  }, [timeZone, scheduleDate]);

  const editScheduleDate = useCallback((value: string) => {
    touchedRef.current = true;
    setScheduleDate(value);
  }, []);
  const loadScheduledInstant = useCallback(
    (scheduledAt: string) => {
      timeZoneRef.current = timeZone;
      setScheduleDate(instantToWallClock(scheduledAt, timeZone, false));
    },
    [timeZone],
  );
  return { scheduleDate, setScheduleDate, editScheduleDate, loadScheduledInstant };
}

export function useComposerSchedule({
  initialDate,
  initialPostId,
  timeZone,
  selectedProfileIds,
}: {
  initialDate: Date | string | undefined;
  initialPostId: string | undefined;
  timeZone: string;
  selectedProfileIds: readonly string[];
}) {
  const [publishMode, setPublishMode] = useState<PublishMode>(
    initialDate !== undefined ? "schedule" : "draft",
  );
  const [selectedQueueId, setSelectedQueueId] = useState("");
  const date = useScheduleDate(initialDate, initialPostId, timeZone);
  const queueQuery = useQueues(
    useSessionScope(),
    selectedProfileIds.length === 1 ? selectedProfileIds[0] : null,
    publishMode === "queue",
  );
  const queues = useMemo(
    () => queueQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [queueQuery.data],
  );
  const selectedQueue = useMemo(
    () => queues.find((queue) => queue.id === selectedQueueId),
    [queues, selectedQueueId],
  );
  const reset = useCallback(() => setSelectedQueueId(""), []);
  return {
    ...date,
    timeZone,
    publishMode,
    setPublishMode,
    selectedQueueId,
    setSelectedQueueId,
    queueQuery,
    queues,
    selectedQueue,
    reset,
  };
}
export type ComposerSchedule = ReturnType<typeof useComposerSchedule>;
