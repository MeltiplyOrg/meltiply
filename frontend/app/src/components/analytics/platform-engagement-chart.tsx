import { useReducedMotion } from "motion/react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { platformDisplayName } from "@/lib/platforms";
import { useI18n } from "@/lib/i18n";
import type { Language } from "@/lib/i18n";
import { analyticsMetricLabel } from "./analytics-toolbar";
import { formatAnalyticsInteger } from "./analytics-helpers";
import { ChartTooltipPanel } from "./chart-tooltip-panel";
import type { PlatformMetrics } from "@/types";

const ENGAGEMENT_METRICS = ["likes", "comments", "shares"] as const;

type EngagementMetric = (typeof ENGAGEMENT_METRICS)[number];

const ENGAGEMENT_COLORS: Record<EngagementMetric, string> = {
  likes: "var(--accent)",
  comments: "var(--ink-2)",
  shares: "var(--teal)",
};

interface PlatformChartDatum extends Record<string, unknown> {
  comments: number;
  destinations: number;
  label: string;
  likes: number;
  platform: PlatformMetrics["platform"];
  shares: number;
  total: number;
  views: number;
}

interface PlatformTooltipItem {
  payload?: PlatformChartDatum;
}

interface PlatformEngagementChartProps {
  rows: readonly PlatformMetrics[];
  rangeLabel: string;
  unsupportedPlatforms: readonly PlatformMetrics["platform"][];
}

export function comparablePlatformRows(
  rows: readonly PlatformMetrics[],
  unsupportedPlatforms: readonly PlatformMetrics["platform"][],
): PlatformMetrics[] {
  return rows.filter(
    (row) => !unsupportedPlatforms.includes(row.platform) && row.last_synced_at !== null,
  );
}

function PlatformEngagementTooltip({
  active,
  payload,
  language,
}: {
  active?: boolean;
  payload?: readonly PlatformTooltipItem[];
  language: Language;
}) {
  const { t } = useI18n();
  const datum = payload?.[0]?.payload;
  if (!active || !datum) return <span className="p-4" />;
  return (
    <ChartTooltipPanel
      title={datum.label}
      className="min-w-48"
      rows={ENGAGEMENT_METRICS.map((metric) => ({
        key: metric,
        label: analyticsMetricLabel(metric, t),
        value: formatAnalyticsInteger(datum[metric], language),
      }))}
      footer={
        <>
          <div className="flex items-baseline justify-between gap-4 border-t border-line pt-1">
            <span className="text-ink-2">{t("Total engagement")}</span>
            <span className="font-mono font-medium tabular-nums text-ink">
              {formatAnalyticsInteger(datum.total, language)}
            </span>
          </div>
          <div className="text-ink-3">
            {t("{count} posts", { count: formatAnalyticsInteger(datum.destinations, language) })} ·{" "}
            {t("Views")}: {formatAnalyticsInteger(datum.views, language)}
          </div>
        </>
      }
    />
  );
}

function EngagementLegend() {
  const { t } = useI18n();
  return (
    <ul className="flex flex-wrap justify-end gap-x-4 gap-y-1 pb-4 text-xs text-ink-2">
      {ENGAGEMENT_METRICS.map((metric) => (
        <li key={metric} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-xs bg-(--series-color)"
            style={{ "--series-color": ENGAGEMENT_COLORS[metric] }}
          />
          <span>{analyticsMetricLabel(metric, t)}</span>
        </li>
      ))}
    </ul>
  );
}

export function PlatformEngagementChart({
  rows,
  rangeLabel,
  unsupportedPlatforms,
}: PlatformEngagementChartProps): React.ReactElement {
  const { t, language } = useI18n();
  const reduceMotion = useReducedMotion() ?? false;
  const supportedRows = rows.filter((row) => !unsupportedPlatforms.includes(row.platform));
  const chartRows = comparablePlatformRows(rows, unsupportedPlatforms);
  const awaiting = supportedRows.filter((row) => row.last_synced_at === null);
  const data: PlatformChartDatum[] = chartRows
    .map((row) => ({
      comments: row.comments,
      destinations: row.post_count,
      label: platformDisplayName(row.platform),
      likes: row.likes,
      platform: row.platform,
      shares: row.shares,
      total: row.likes + row.comments + row.shares,
      views: row.views,
    }))
    .sort((left, right) => right.total - left.total || left.label.localeCompare(right.label));
  if (data.length === 0) {
    return (
      <div className="flex min-h-56 flex-col items-center justify-center gap-2 px-4 text-center">
        <p className="text-sm text-ink-2">{t("No platform metrics recorded in this range yet.")}</p>
        {awaiting.length > 0 && (
          <p className="text-xs text-ink-3">
            {t("Awaiting first sync: {platforms}", {
              platforms: awaiting.map((row) => platformDisplayName(row.platform)).join(", "),
            })}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-2">
      <div
        role="img"
        aria-label={t("Likes, comments, and shares by platform for {range}", { range: rangeLabel })}
        className="flex min-h-48 flex-1 flex-col text-xs"
      >
        <ResponsiveContainer
          width="100%"
          height="100%"
          className="min-h-0 w-full flex-1"
          initialDimension={{ width: 320, height: 200 }}
        >
          <BarChart
            accessibilityLayer
            data={data}
            layout="vertical"
            barCategoryGap={10}
            margin={{ bottom: 0, left: 0, right: 12, top: 8 }}
          >
            <CartesianGrid horizontal={false} vertical stroke="var(--line)" strokeDasharray="3 3" />
            <XAxis
              type="number"
              allowDecimals={false}
              axisLine={false}
              tickLine={false}
              tickMargin={8}
              minTickGap={8}
              stroke="var(--ink-3)"
              tickFormatter={(value: number) => formatAnalyticsInteger(value, language)}
            />
            <YAxis
              type="category"
              dataKey="label"
              width={96}
              interval={0}
              axisLine={false}
              tickLine={false}
              tickMargin={8}
              minTickGap={8}
              stroke="var(--ink-3)"
            />
            <Tooltip
              cursor={false}
              animationDuration={200}
              content={<PlatformEngagementTooltip language={language} />}
            />
            <Legend align="right" verticalAlign="top" content={<EngagementLegend />} />
            {ENGAGEMENT_METRICS.map((metric) => (
              <Bar
                key={metric}
                dataKey={metric}
                name={analyticsMetricLabel(metric, t)}
                stackId="engagement"
                fill={ENGAGEMENT_COLORS[metric]}
                radius={0}
                barSize={22}
                isAnimationActive={!reduceMotion}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="sr-only">
        <table>
          <caption>{t("Engagement by platform")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("Platform")}</th>
              {ENGAGEMENT_METRICS.map((metric) => (
                <th key={metric} scope="col">
                  {analyticsMetricLabel(metric, t)}
                </th>
              ))}
              <th scope="col">{t("Total engagement")}</th>
              <th scope="col">{t("Published destinations")}</th>
              <th scope="col">{t("Views")}</th>
            </tr>
          </thead>
          <tbody>
            {data.map((row) => (
              <tr key={row.platform}>
                <th scope="row">{row.label}</th>
                {ENGAGEMENT_METRICS.map((metric) => (
                  <td key={metric}>{formatAnalyticsInteger(row[metric], language)}</td>
                ))}
                <td>{formatAnalyticsInteger(row.total, language)}</td>
                <td>{formatAnalyticsInteger(row.destinations, language)}</td>
                <td>{formatAnalyticsInteger(row.views, language)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {awaiting.length > 0 && (
        <p className="text-xs text-ink-3">
          {t("Awaiting first sync: {platforms}", {
            platforms: awaiting.map((row) => platformDisplayName(row.platform)).join(", "),
          })}
        </p>
      )}
    </div>
  );
}
