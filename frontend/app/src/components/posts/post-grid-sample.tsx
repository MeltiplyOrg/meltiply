import { cn } from "@meltiply/ui/utils";
import { brandProfileColorClass } from "@/types";
import { PostCard, type PostCardProps } from "./post-card";
import { SAMPLE_BRAND_PROFILES, SAMPLE_POST_ROWS } from "./post-sample";
import { SelectAllPostsRow } from "./select-all-posts-row";

const SAMPLE_CARD_COUNT = 8;

export function PostGridSample({
  gridColumnClass,
  onSelectAll,
  ...handlers
}: Pick<PostCardProps, "onToggleSelection" | "onViewDetails" | "onEdit" | "onDelete"> & {
  gridColumnClass: string;
  onSelectAll: () => void;
}) {
  const [profile] = SAMPLE_BRAND_PROFILES;
  return (
    <>
      <SelectAllPostsRow checked={false} disabled onChange={onSelectAll} />
      <div className={cn("grid gap-3", gridColumnClass)}>
        {SAMPLE_POST_ROWS.slice(0, SAMPLE_CARD_COUNT).map((post) => (
          <PostCard
            key={post.id}
            post={post}
            postId={post.id}
            profileName={profile.name}
            profileColorClass={brandProfileColorClass(profile.color)}
            selected={false}
            selectionDisabled
            canMutate={false}
            canDelete={false}
            {...handlers}
          />
        ))}
      </div>
    </>
  );
}
