import React, { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { LayoutGrid, Plus } from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { MeasuredSkeleton } from "@meltiply/ui/measured-skeleton";
import { Empty, EmptyIcon, EmptyTitle, EmptyDescription } from "@meltiply/ui/empty";
import { cn } from "@meltiply/ui/utils";
import { useI18n } from "@/lib/i18n";
import { brandProfileColorClass } from "@/types";
import { PostCard } from "./post-card";
import { useSmoothScrollContainer } from "@/components/layout/smooth-scroll";
import type { BrandProfile, PostRow, PostSelectionProps } from "./types";
import { PostGridSample } from "./post-grid-sample";
import { SelectAllPostsRow } from "./select-all-posts-row";

export interface PostGridCardViewProps extends PostSelectionProps {
  posts: PostRow[];
  isLoading: boolean;
  gridColumnClass: string;
  page: number;
  footer: React.ReactNode;
  brandProfiles: BrandProfile[];
  canMutate: boolean;
  canDelete: (post: PostRow) => boolean;
  onEdit: (postId: string) => void;
  onDelete: (postId: string) => void;
  canCreate: boolean;
  onCreatePost: () => void;
  onViewDetails: (postId: string) => void;
}

const GRID_VIEWPORT_CLASS = "min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-3.5 sm:px-6";

export const PostGridCardView = React.memo(function PostGridCardView({
  posts,
  isLoading,
  gridColumnClass,
  page,
  footer,
  brandProfiles,
  canMutate,
  canDelete,
  onEdit,
  onDelete,
  canCreate,
  onCreatePost,
  onViewDetails,
  selectedIds,
  onToggleSelection,
  onSetSelection,
  selectionDisabled,
  canSelect,
}: PostGridCardViewProps) {
  const { t } = useI18n();
  const scrollRef = useSmoothScrollContainer();
  const viewportRef = useRef<HTMLDivElement>(null);
  const attachViewport = useCallback(
    (node: HTMLDivElement | null) => {
      viewportRef.current = node;
      scrollRef(node);
    },
    [scrollRef],
  );
  useLayoutEffect(() => {
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }, [page]);
  const profiles = useMemo(
    () => new Map(brandProfiles.map((profile) => [profile.id, profile])),
    [brandProfiles],
  );
  const selectablePosts = canSelect ? posts.filter(canSelect) : posts;
  const selectableIds = selectablePosts.map((post) => post.id);
  const selectedCount = selectableIds.reduce((count, id) => count + Number(selectedIds.has(id)), 0);
  const allSelected = selectableIds.length > 0 && selectedCount === selectableIds.length;
  const selectAll = () => onSetSelection(selectableIds, !allSelected);
  if (isLoading)
    return (
      <div className={cn(GRID_VIEWPORT_CLASS, "overflow-hidden")}>
        <MeasuredSkeleton
          label={t("Loading posts…")}
          sample={
            <PostGridSample
              gridColumnClass={gridColumnClass}
              onSelectAll={selectAll}
              onToggleSelection={onToggleSelection}
              onViewDetails={onViewDetails}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          }
        />
      </div>
    );
  if (posts.length === 0)
    return (
      <div ref={attachViewport} className={GRID_VIEWPORT_CLASS}>
        <Empty className="m-auto border-0">
          <EmptyIcon>
            <LayoutGrid className="size-5" />
          </EmptyIcon>
          <EmptyTitle>{t("No posts match filters")}</EmptyTitle>
          <EmptyDescription>
            {t("Try adjusting your search query, status, or date range filters.")}
          </EmptyDescription>
          {canCreate && (
            <Button variant="outline" onClick={onCreatePost} className="mt-3">
              <Plus className="size-3.5" />
              {t("Create post")}
            </Button>
          )}
        </Empty>
        {footer}
      </div>
    );
  return (
    <div ref={attachViewport} className={cn(GRID_VIEWPORT_CLASS, selectedIds.size > 0 && "pb-32")}>
      <SelectAllPostsRow
        checked={allSelected}
        disabled={selectionDisabled || selectableIds.length === 0}
        onChange={selectAll}
      />
      <div className={cn("grid gap-3", gridColumnClass)}>
        {posts.map((post) => {
          const profile = profiles.get(post.brandProfileId);
          return (
            <PostCard
              key={post.id}
              post={post}
              postId={post.id}
              profileName={profile?.name ?? t("Unknown profile")}
              profileColorClass={profile ? brandProfileColorClass(profile.color) : "bg-line"}
              selected={selectedIds.has(post.id)}
              selectionDisabled={selectionDisabled || !(canSelect?.(post) ?? true)}
              onToggleSelection={onToggleSelection}
              canMutate={canMutate}
              canDelete={canDelete(post)}
              onViewDetails={onViewDetails}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          );
        })}
      </div>
      {footer}
    </div>
  );
});
