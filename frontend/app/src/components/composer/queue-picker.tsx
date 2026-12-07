import { Button } from "@meltiply/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meltiply/ui/select";
import { userFacingErrorMessage } from "@/lib/frontend-errors";
import { useI18n } from "@/lib/i18n";
import type { Post } from "@/types";
import type { ComposerSchedule } from "./use-composer-schedule";

export function QueuePicker({
  schedule,
  profileCount,
  membership,
  onSelect,
  onManage,
}: {
  schedule: ComposerSchedule;
  profileCount: number;
  membership: Post["queue_membership"] | undefined;
  onSelect: (queueId: string) => void;
  onManage: () => void;
}) {
  const { t, language } = useI18n();
  const { queueQuery, queues, selectedQueue } = schedule;
  return (
    <div className="space-y-2">
      <Select value={selectedQueue?.id ?? ""} onValueChange={onSelect}>
        <SelectTrigger
          aria-label={t("Publishing Queue")}
          disabled={queueQuery.isPending || profileCount !== 1}
        >
          <SelectValue placeholder={t("Choose a Queue")} />
        </SelectTrigger>
        <SelectContent>
          {queues.map((queue) => (
            <SelectItem key={queue.id} value={queue.id}>
              {queue.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {selectedQueue && <p className="text-xs text-ink-3">{selectedQueue.timezone}</p>}
      {queueQuery.error && (
        <p role="alert" className="text-xs text-destructive">
          {userFacingErrorMessage(queueQuery.error, language)}
        </p>
      )}
      {queueQuery.hasNextPage && (
        <Button
          variant="outline"
          onClick={() => {
            void queueQuery.fetchNextPage();
          }}
          disabled={queueQuery.isFetchingNextPage}
        >
          {t("Load more Queues")}
        </Button>
      )}
      <Button variant="link" onClick={onManage}>
        {t("Manage Queues")}
      </Button>
      {membership && (
        <p className="text-xs text-ink-2">
          {t("Assigned: {time}", {
            time: new Date(membership.assigned_at).toLocaleString(language),
          })}
        </p>
      )}
    </div>
  );
}
