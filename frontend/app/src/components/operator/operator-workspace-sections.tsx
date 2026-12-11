import { useI18n } from "@/lib/i18n";
import type { OperatorWorkspaceDetail } from "@/lib/operator-api";

import { formatStorage } from "@/lib/format-storage";

export function UsageSection({ workspace }: { workspace: OperatorWorkspaceDetail }) {
  const { t } = useI18n();
  const { entitlements, usage } = workspace;
  return (
    <section aria-label={t("Details")} className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t("Details")}</h2>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="font-medium">{t("Plan tier")}</dt>
        <dd>{entitlements.plan_tier}</dd>
        <dt className="font-medium">{t("Status")}</dt>
        <dd>{entitlements.status}</dd>
        <dt className="font-medium">{t("Publishing frozen")}</dt>
        <dd>{entitlements.publishing_frozen ? t("Yes") : t("No")}</dd>
        <dt className="font-medium">{t("Connected accounts")}</dt>
        <dd>
          {usage.connected_accounts} / {entitlements.limits.connected_accounts}
        </dd>
        <dt className="font-medium">{t("Daily publishes today")}</dt>
        <dd>
          {usage.daily_publishes_today} / {entitlements.limits.daily_publishes}
        </dd>
        <dt className="font-medium">{t("Storage used")}</dt>
        <dd>
          {formatStorage(usage.storage_bytes)} / {formatStorage(entitlements.limits.storage_bytes)}
        </dd>
        <dt className="font-medium">{t("Overrides")}</dt>
        <dd>
          {entitlements.overrides.connected_accounts ?? t("None")},{" "}
          {entitlements.overrides.daily_publishes ?? t("None")},{" "}
          {entitlements.overrides.storage_bytes ?? t("None")}
        </dd>
      </dl>
    </section>
  );
}

export function ListsSection({ workspace }: { workspace: OperatorWorkspaceDetail }) {
  const { t } = useI18n();
  return (
    <>
      <section aria-label={t("Members")} className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("Members")}</h2>
        <ul className="flex flex-col gap-1 text-sm">
          {workspace.members.map((member) => (
            <li key={member.user_id}>
              {member.display_name ?? member.email} ({member.email}) — {member.role},{" "}
              {member.status}
            </li>
          ))}
        </ul>
      </section>
      <section aria-label={t("Channels")} className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("Channels")}</h2>
        <ul className="flex flex-col gap-1 text-sm">
          {workspace.connected_channels.map((channel) => (
            <li key={channel.platform_user_id}>
              {channel.platform} — {channel.handle ?? channel.platform_user_id} (
              {channel.connection_status})
            </li>
          ))}
        </ul>
      </section>
      <section aria-label={t("Failed publishes")} className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("Failed publishes")}</h2>
        {workspace.recent_failed_distributions.length === 0 ? (
          <p className="text-sm">{t("No failed publishes.")}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {workspace.recent_failed_distributions.map((failed) => (
              <li key={failed.id}>
                {failed.platform} — {failed.failure_code ?? t("None")} (
                {new Date(failed.created_at).toLocaleString()})
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
