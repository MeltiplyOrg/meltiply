import { Card, CardContent, CardHeader, CardTitle } from "@meltiply/ui/card";
import { MeasuredSkeleton } from "@meltiply/ui/measured-skeleton";
import { useI18n } from "@/lib/i18n";
import { MetricCards } from "./metric-cards";

function AnalyticsLoadingBody({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-lenis-prevent>
      <div className="flex w-full flex-col gap-3 px-4 pb-8 pt-3 sm:px-6">{children}</div>
    </div>
  );
}

export function AnalyticsLoadingSkeleton() {
  const { t } = useI18n();
  return (
    <AnalyticsLoadingBody>
      <MeasuredSkeleton
        label={t("Loading analytics…")}
        sample={
          <>
            <MetricCards
              totals={{
                views: 2048,
                likes: 128,
                comments: 24,
                shares: 12,
                post_count: 8,
                watch_time_sec: 0,
                reach: 1024,
                impressions: 2048,
              }}
            />
            <p className="text-xs tabular-nums text-ink-3">{t("Not synced yet")}</p>
            <Card className="h-72 rounded-card">
              <CardHeader>
                <CardTitle>{t("Analytics")}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="h-40 rounded-control bg-muted" />
              </CardContent>
            </Card>
            <Card className="h-80 rounded-card">
              <CardHeader>
                <CardTitle>{t("Analytics")}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="h-40 rounded-control bg-muted" />
              </CardContent>
            </Card>
          </>
        }
      />
    </AnalyticsLoadingBody>
  );
}
