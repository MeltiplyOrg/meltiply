import { Calendar, Layers, Save, Send } from "lucide-react";
import { SegmentedControl } from "@meltiply/ui/segmented-control";
import { useI18n } from "@/lib/i18n";
import type { Post } from "@/types";
import { PUBLISH_MODES, type PublishMode } from "./composer-content";
import { ComposerSection } from "./composer-section";
import { QueuePicker } from "./queue-picker";
import { ScheduleDateTime } from "./schedule-date-time";
import type { Translate } from "./provider-descriptor";
import type { ComposerSchedule } from "./use-composer-schedule";

export const PUBLISH_MODE_ICONS = {
  draft: Save,
  queue: Layers,
  schedule: Calendar,
  now: Send,
} as const;

function publishModeOption(mode: PublishMode, t: Translate): string {
  switch (mode) {
    case "draft":
      return t("Draft");
    case "queue":
      return t("Queue");
    case "schedule":
      return t("Schedule");
    case "now":
      return t("Now");
  }
}

function publishModeHint(mode: PublishMode, count: number, t: Translate): string {
  if (mode === "draft")
    return t("Saves this post's text, attachments, and channel settings without publishing");
  if (mode === "queue")
    return t(
      "Assigns the next free future slot without changing your content or Channel settings.",
    );
  return mode === "schedule"
    ? t("Queues this post to {count} channel(s) at the selected time.", { count })
    : t("Queues this post to {count} channel(s) right away.", { count });
}

export function PublishingSection({
  schedule,
  channelCount,
  profileCount,
  membership,
  markDirty,
  onManageQueues,
}: {
  schedule: ComposerSchedule;
  channelCount: number;
  profileCount: number;
  membership: Post["queue_membership"] | undefined;
  markDirty: () => void;
  onManageQueues: () => void;
}) {
  const { t } = useI18n();
  const { publishMode, setPublishMode } = schedule;
  return (
    <ComposerSection icon={Send} title={t("Publishing")}>
      <SegmentedControl
        options={PUBLISH_MODES}
        value={publishMode}
        onChange={setPublishMode}
        label={t("Publishing")}
        fill
        className="w-full"
        renderOption={(mode) => {
          const Icon = PUBLISH_MODE_ICONS[mode];
          return (
            <>
              <Icon className="size-3.5" />
              <span>{publishModeOption(mode, t)}</span>
            </>
          );
        }}
      />

      {publishMode === "schedule" && (
        <ScheduleDateTime
          value={schedule.scheduleDate}
          timeZone={schedule.timeZone}
          onChange={(value) => {
            schedule.editScheduleDate(value);
            markDirty();
          }}
        />
      )}
      {publishMode === "queue" && (
        <QueuePicker
          schedule={schedule}
          profileCount={profileCount}
          membership={membership}
          onSelect={(queueId) => {
            schedule.setSelectedQueueId(queueId);
            markDirty();
          }}
          onManage={onManageQueues}
        />
      )}

      <p className="text-(length:--font-size-micro) text-ink-3">
        {publishModeHint(publishMode, channelCount, t)}
      </p>
    </ComposerSection>
  );
}
