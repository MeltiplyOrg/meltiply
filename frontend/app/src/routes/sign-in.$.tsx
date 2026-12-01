import { createFileRoute } from "@tanstack/react-router";

import { validateSignInSearch } from "@/lib/sign-in-search";

import SignInRoute from "@/app/sign-in-route";

export const Route = createFileRoute("/sign-in/$")({
  component: SignInRoute,
  validateSearch: validateSignInSearch,
});
