import { malformed } from "./failures";
import type { ProviderHttpClient, ProviderHttpRequest } from "./http";
import type { OAuthAuthorizationInput, ProviderRequestContext } from "./types";
import { exactRedirectUri, formHeaders, record, required } from "./values";

const oauthStateMaxChars = 1_024;

export function addSeconds(now: Date, value: unknown, maxSeconds: number): string {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > maxSeconds) {
    throw malformed();
  }
  return new Date(now.getTime() + value * 1_000).toISOString();
}

export function assertConfiguredRedirectUri(attempted: string, configured: string): void {
  if (exactRedirectUri(attempted) !== configured) {
    throw new TypeError("OAuth redirect URI does not match configuration");
  }
}

export function authorizationCodeUrl(
  endpoint: string,
  input: OAuthAuthorizationInput,
  configuredRedirectUri: string,
  parameters: Readonly<Record<string, string>>,
): string {
  assertConfiguredRedirectUri(input.redirectUri, configuredRedirectUri);
  const url = new URL(endpoint);
  for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
  url.searchParams.set("redirect_uri", configuredRedirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", required("state", input.state, oauthStateMaxChars));
  return url.toString();
}

export async function postForm(
  http: ProviderHttpClient,
  context: ProviderRequestContext,
  url: string,
  fields: Readonly<Record<string, string>>,
  classifyErrorBody?: ProviderHttpRequest["classifyErrorBody"],
) {
  const response = await http.request(context, {
    body: new URLSearchParams(fields),
    classifyErrorBody,
    headers: formHeaders,
    method: "POST",
    url,
  });
  return record(response.body);
}

export interface AuthorizationCodeExchangeRequest {
  classifyErrorBody?: ProviderHttpRequest["classifyErrorBody"];
  clientIdField?: "client_id" | "client_key";
  clientId: string;
  clientSecret: string;
  code: string;
  codeVerifier?: string;
  redirectUri: string;
  tokenUrl: string;
}

export function exchangeAuthorizationCodeForm(
  http: ProviderHttpClient,
  context: ProviderRequestContext,
  request: AuthorizationCodeExchangeRequest,
) {
  return postForm(
    http,
    context,
    request.tokenUrl,
    {
      [request.clientIdField ?? "client_id"]: request.clientId,
      client_secret: request.clientSecret,
      code: required("authorizationCode", request.code),
      ...(request.codeVerifier === undefined ? {} : { code_verifier: request.codeVerifier }),
      grant_type: "authorization_code",
      redirect_uri: request.redirectUri,
    },
    request.classifyErrorBody,
  );
}
