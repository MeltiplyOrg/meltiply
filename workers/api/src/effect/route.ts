import { Effect } from "effect";
import { ActiveOrganizationRequiredError, type RequestContext } from "@meltiply/domain";
import { ProviderAdapterError } from "@meltiply/providers";

import { CoreApiError } from "../api-errors";

function classifyRouteError(
  cause: unknown,
): CoreApiError | ActiveOrganizationRequiredError | ProviderAdapterError {
  if (
    cause instanceof CoreApiError ||
    cause instanceof ActiveOrganizationRequiredError ||
    cause instanceof ProviderAdapterError
  ) {
    return cause;
  }
  throw cause;
}

function isPromiseLike<A>(value: unknown): value is PromiseLike<A> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    return false;
  }
  return typeof Reflect.get(value, "then") === "function";
}

export function fromPromise<A>(
  operation: () => PromiseLike<A> | A,
): Effect.Effect<
  A,
  CoreApiError | ActiveOrganizationRequiredError | ProviderAdapterError,
  RequestContext
> {
  return Effect.suspend(() => {
    let result: PromiseLike<A> | A;
    try {
      result = operation();
    } catch (cause) {
      return Effect.fail(classifyRouteError(cause));
    }
    if (isPromiseLike(result)) {
      return Effect.tryPromise({
        catch: classifyRouteError,
        try: () => Promise.resolve(result),
      });
    }
    return Effect.succeed(result);
  });
}
