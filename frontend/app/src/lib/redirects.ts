import { redirect } from "@tanstack/react-router";

export function redirectToPosts(): never {
  throw redirect({ to: "/posts", replace: true });
}

export function redirectToSignIn(redirectTo: string): never {
  throw redirect({ to: "/sign-in", replace: true, search: { redirect: redirectTo } });
}
