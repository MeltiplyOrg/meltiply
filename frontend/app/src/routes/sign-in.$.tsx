import { createFileRoute } from "@tanstack/react-router";

import { validateSignInSearch } from "@/lib/sign-in-search";

import SignInRoute from "@/app/sign-in-route";

function SignInSplatRoute(): React.ReactElement {
  const search = Route.useSearch();
  return <SignInRoute search={search} />;
}

export const Route = createFileRoute("/sign-in/$")({
  component: SignInSplatRoute,
  validateSearch: validateSignInSearch,
});
