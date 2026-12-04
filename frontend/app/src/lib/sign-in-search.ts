export type SignInSearch = {
  error?: true;
  recovery?: string;
  redirect?: string;
  token?: string;
  verified?: true;
};

type SignInSearchInput = {
  error?: unknown;
  recovery?: unknown;
  redirect?: unknown;
  token?: unknown;
  verified?: unknown;
};

function isString(value: unknown): value is string {
  return typeof value === "string";
}

export function validateSignInSearch(search: SignInSearchInput): SignInSearch {
  return {
    ...("error" in search ? { error: true as const } : {}),
    ...(isString(search.recovery) ? { recovery: search.recovery } : {}),
    ...(isString(search.redirect) ? { redirect: search.redirect } : {}),
    ...(isString(search.token) ? { token: search.token } : {}),
    ...("verified" in search ? { verified: true as const } : {}),
  };
}
