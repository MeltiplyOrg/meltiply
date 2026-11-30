import { Effect } from "effect";
import {
  REPORTING_MAX_DELIVERY_BATCH,
  ReportingService,
  type DeliverySummary,
} from "@meltiply/reporting";

import { classifyJobError, type AutomationJobError } from "./effect/index";

export const deliverImprovementReports: Effect.Effect<
  DeliverySummary,
  AutomationJobError,
  ReportingService
> = Effect.flatMap(ReportingService, (reporting) =>
  reporting.deliverPending({ limit: REPORTING_MAX_DELIVERY_BATCH }),
).pipe(Effect.catch((cause) => Effect.fail(classifyJobError(cause))));
