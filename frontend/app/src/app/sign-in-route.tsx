import { AuthBoundary } from "@/components/auth/auth-boundary";
import { SignInForm } from "@/components/auth/sign-in-form";
import { sameOriginPath } from "@/lib/navigation";
import type { SignInSearch } from "@/lib/sign-in-search";

export default function SignInRoute({ search }: { search: SignInSearch }): React.ReactElement {
  const redirectTo = sameOriginPath(search.redirect ?? null) ?? "/posts";
  return (
    <AuthBoundary>
      <main className="flex min-h-screen items-center justify-center bg-canvas px-4 py-8 sm:px-8 sm:py-12">
        <SignInForm redirectTo={redirectTo} search={search} />
      </main>
    </AuthBoundary>
  );
}
