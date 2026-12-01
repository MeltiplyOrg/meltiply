export type SignInSearch = {
  error?: true;
  recovery?: string;
  redirect?: string;
  token?: string;
  verified?: true;
};

export function validateSignInSearch(search: Record<string, unknown>): SignInSearch {
  return {
    ...("error" in search ? { error: true as const } : {}),
    ...(typeof search.recovery === "string" ? { recovery: search.recovery } : {}),
    ...(typeof search.redirect === "string" ? { redirect: search.redirect } : {}),
    ...(typeof search.token === "string" ? { token: search.token } : {}),
    ...("verified" in search ? { verified: true as const } : {}),
  };
}
