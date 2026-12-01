import { createFileRoute } from "@tanstack/react-router";

import Page from "@/app/(dashboard)/analytics/page";

export const Route = createFileRoute("/_authenticated/analytics")({
  component: Page,
});
