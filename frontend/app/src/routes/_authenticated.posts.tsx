import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";
import { postsDraftParam } from "@/lib/posts-search";
import { postsInfiniteQueryOptions } from "@/lib/queries";

import Page from "@/app/(dashboard)/posts/page";

const postsScope = { isSignedIn: true, workspaceId: null, brandProfileId: null } as const;

export const Route = createFileRoute("/_authenticated/posts")({
  validateSearch: (search) => ({
    ...search,
    ...(postsDraftParam(search.status) ? { status: "draft" as const } : {}),
  }),
  loaderDeps: ({ search }) => ({
    status: postsDraftParam(search.status),
  }),
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchInfiniteQuery(
      postsInfiniteQueryOptions(postsScope, deps.status ? { status: deps.status } : {}),
    );
  },
  errorComponent,
  component: Page,
});
