import { createFileRoute } from "@tanstack/react-router";

import { AuthenticatedShell } from "@/app/authenticated-shell";

export const Route = createFileRoute("/_authenticated")({
  component: AuthenticatedShell,
});
