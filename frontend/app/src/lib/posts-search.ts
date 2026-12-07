import type { PostStatusFilter } from "@/components/posts/types";

export function resolvePostsStatusFilter(statusParam: string | null): PostStatusFilter {
  return statusParam === "scheduled" ||
    statusParam === "draft" ||
    statusParam === "published" ||
    statusParam === "failed"
    ? statusParam
    : "all";
}

type SearchParamValue = unknown;

export function postsDraftParam(status: SearchParamValue): "draft" | undefined {
  return status === "draft" ? "draft" : undefined;
}
