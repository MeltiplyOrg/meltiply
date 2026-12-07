import { redirect } from "@tanstack/react-router";

export function redirectToPosts(): never {
  throw redirect({ to: "/posts", replace: true });
}
