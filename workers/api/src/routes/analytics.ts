import { Effect } from "effect";
import type { Hono } from "hono";

import { requireActor } from "../authorization";
import * as contract from "../contract/analytics";
import type { AnalyticsFilters } from "../core-types";
import { fromPromise } from "../effect/route";
import type { ApiWorkerEnvironment } from "../bindings";
import { registerQuery } from "../contract/register";
import type { CoreRouteServices } from "./shared";

function filters(query: contract.CohortQuery): AnalyticsFilters {
  return {
    end: new Date(query.end),
    start: new Date(query.start),
    ...(query.platform ? { platform: query.platform } : {}),
    ...(query.brand_profile_id ? { brandProfileId: query.brand_profile_id } : {}),
    ...(query.account_id ? { accountId: query.account_id } : {}),
    ...(query.format ? { format: query.format } : {}),
  };
}

export function registerAnalyticsRoutes(
  app: Hono<ApiWorkerEnvironment>,
  services: CoreRouteServices,
): void {
  registerQuery(app, contract.getAnalyticsSummary, (c, _params, query) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      return yield* core.summaryAnalytics(c.env, requireActor(c).claims, filters(query));
    }),
  );

  registerQuery(app, contract.getAnalyticsPosts, (c, _params, query) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      return yield* core.analyticsPosts(c.env, requireActor(c).claims, {
        ...filters(query),
        limit: query.limit,
        metric: query.metric ?? "views",
        offset: query.offset,
      });
    }),
  );

  registerQuery(app, contract.getAnalyticsDashboard, (c, _params, query) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      return yield* core.dashboardAnalytics(c.env, requireActor(c).claims, filters(query));
    }),
  );

  registerQuery(
    app,
    contract.getDistributionAnalytics,
    (c, { distribution_id: distributionId }, query) =>
      Effect.gen(function* () {
        const core = yield* fromPromise(services.service);
        const snapshots = yield* core.distributionAnalytics(
          c.env,
          requireActor(c).claims,
          distributionId,
          {
            end: query.end === undefined ? undefined : new Date(query.end),
            limit: query.limit,
            start: query.start === undefined ? undefined : new Date(query.start),
          },
        );
        return { snapshots };
      }),
  );
}
