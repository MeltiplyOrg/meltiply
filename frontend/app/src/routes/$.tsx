import { createFileRoute } from "@tanstack/react-router";

import { redirectToPosts } from "@/lib/redirects";

export const Route = createFileRoute("/$")({
  beforeLoad: redirectToPosts,
});
