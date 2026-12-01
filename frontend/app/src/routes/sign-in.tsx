import { createFileRoute, Outlet } from "@tanstack/react-router";

import { validateSignInSearch } from "@/lib/sign-in-search";

export const Route = createFileRoute("/sign-in")({
  component: Outlet,
  validateSearch: validateSignInSearch,
});
