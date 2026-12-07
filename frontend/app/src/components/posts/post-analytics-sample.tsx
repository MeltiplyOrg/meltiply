import { Card, CardContent, CardHeader, CardTitle } from "@meltiply/ui/card";
import { useI18n } from "@/lib/i18n";
import type { PostAnalyticsSummary } from "./posts-helpers";
import { postAnalyticsColumns } from "./post-view-options";

const SAMPLE_SERIES = [
  ["likes", "comments", "shares"],
  ["reach", "impressions", "views"],
] as const;

export function PostTimelinesSample() {
  const { t } = useI18n();
  const labels = new Map(postAnalyticsColumns(t).map((column) => [column.id, column.name]));
  return (
    <div className="grid gap-4">
      {[t("Engagement over time"), t("Reach & impressions over time")].map((title, index) => (
        <Card key={title} className="min-w-0">
          <CardHeader className="p-4 pb-0">
            <CardTitle className="text-sm">{title}</CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-3">
            <div className="flex h-52 flex-col gap-3">
              <div className="flex-1" skullet-block="" />
              <div className="flex justify-center gap-4 text-(length:--font-size-micro)">
                {SAMPLE_SERIES[index].map((id) => (
                  <span key={id}>{labels.get(id)}</span>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function PostAnalyticsSectionSample({
  awaiting,
  metricIds,
  untrackedIds,
}: {
  awaiting: boolean;
  metricIds: readonly PostAnalyticsSummary["untracked"][number][];
  untrackedIds: PostAnalyticsSummary["untracked"];
}) {
  const { t } = useI18n();
  const labels = new Map(postAnalyticsColumns(t).map((column) => [column.id, column.name]));
  return (
    <section className="mt-6.5">
      <h3 className="mb-2 text-(length:--font-size-ui) font-semibold">{t("Analytics")}</h3>
      {awaiting ? (
        <p className="text-(length:--font-size-ui)">
          {t("Metrics appear after the first provider sync.")}
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-x-5 gap-y-0.5 sm:grid-cols-3">
            {metricIds.map((id) => (
              <div
                key={id}
                className="flex items-baseline justify-between gap-2 border-b border-line/60 py-1"
              >
                <dt className="text-(length:--font-size-control)">{labels.get(id) ?? id}</dt>
                <dd className="font-mono tabular-nums text-(length:--font-size-control)">000</dd>
              </div>
            ))}
          </dl>
          <div className="mt-4">
            <PostTimelinesSample />
          </div>
          <p className="mt-2 text-(length:--font-size-micro)">
            {t(
              "Cumulative stored measurements, not live activity. Reach is not deduplicated across channels.",
            )}
          </p>
          {untrackedIds.length > 0 && (
            <p className="mt-1 text-(length:--font-size-micro)">
              {t("Not tracked by the connected providers: {metrics}.", {
                metrics: untrackedIds.map((id) => labels.get(id) ?? id).join(", "),
              })}
            </p>
          )}
        </>
      )}
    </section>
  );
}
