import { createFileRoute } from "@tanstack/react-router";

import Page from "@/app/(dashboard)/posts/page";

export const Route = createFileRoute("/_authenticated/posts")({
  component: Page,
});
