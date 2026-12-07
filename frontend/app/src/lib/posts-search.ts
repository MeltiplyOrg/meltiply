import { Option, Schema } from "effect";

import type { PostStatusFilter } from "@/components/posts/types";

export function resolvePostsStatusFilter(statusParam: string | null): PostStatusFilter {
  return statusParam === "scheduled" ||
    statusParam === "draft" ||
    statusParam === "published" ||
    statusParam === "failed"
    ? statusParam
    : "all";
}

const draftSearchSchema = Schema.Struct({ status: Schema.optional(Schema.Literal("draft")) });

export function postsDraftParam(search: object): "draft" | undefined {
  const parsed = Schema.decodeUnknownOption(draftSearchSchema)(search);
  return Option.isSome(parsed) ? parsed.value.status : undefined;
}
