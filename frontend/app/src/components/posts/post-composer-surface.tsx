import { lazy, Suspense, useMemo } from "react";
import { MeasuredSkeleton } from "@meltiply/ui/measured-skeleton";
import type { WorkspaceView } from "@/lib/navigation";
import { useI18n } from "@/lib/i18n";
import type { PostDrawerSurface } from "./posts-drawer";
import { ComposerSample } from "./composer-sample";

const Composer = lazy(async () => {
  const { Composer } = await import("@/components/composer/composer");
  return { default: Composer };
});

export interface PostComposerSurfaceProps {
  open: boolean;
  initialPostId?: string;
  initialDate?: Date;
  sessionKey: number;
  onClose: () => void;
  onPostSuccess?: () => void;
  onNavigate?: (view: WorkspaceView, options?: { search?: string }) => void;
}

export function usePostComposerSurface({
  open,
  initialPostId,
  initialDate,
  sessionKey,
  onClose,
  onPostSuccess,
  onNavigate,
}: PostComposerSurfaceProps): PostDrawerSurface {
  const { t } = useI18n();

  return useMemo(
    () => ({
      open,
      contentKey: `composer:${sessionKey}:${initialPostId ?? "new"}`,
      title: initialPostId ? t("Edit post") : t("New Post"),
      wide: true,
      onClose,
      body: (
        <Suspense
          fallback={
            <MeasuredSkeleton
              layout="fill"
              label={t("Loading posts…")}
              sample={<ComposerSample />}
            />
          }
        >
          <Composer
            key={sessionKey}
            initialPostId={initialPostId}
            initialDate={initialDate}
            onPostSuccess={onPostSuccess}
            onNavigate={onNavigate}
          />
        </Suspense>
      ),
    }),
    [open, initialPostId, initialDate, sessionKey, onClose, onPostSuccess, onNavigate, t],
  );
}
