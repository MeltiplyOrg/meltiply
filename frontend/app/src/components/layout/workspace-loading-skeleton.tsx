import { MeasuredSkeleton } from "@meltiply/ui/measured-skeleton";
import { WorkspaceShellSample } from "@/components/layout/workspace-shell-sample";
import { useI18n } from "@/lib/i18n";

export function WorkspaceLoadingSkeleton(): React.ReactElement {
  const { t } = useI18n();

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-page pt-(--safe-area-top) pr-(--safe-area-right) pl-(--safe-area-left)">
      <MeasuredSkeleton
        layout="fill"
        label={t("Loading Meltiply…")}
        sample={<WorkspaceShellSample />}
      />
    </div>
  );
}
