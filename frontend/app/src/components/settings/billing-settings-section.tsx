import { errorMessage } from "@meltiply/domain";
import { Alert } from "@meltiply/ui/alert";
import { Button } from "@meltiply/ui/button";

import { useWorkspace } from "@/context/workspace.context";
import { formatStorage } from "@/lib/format-storage";
import { useI18n } from "@/lib/i18n";
import {
  useCreateBillingCheckout,
  useCreateBillingCustomerPortal,
  useWorkspaceEntitlements,
} from "@/lib/queries";
import type { WorkspaceEntitlements } from "@/types";

type BillingPlanTier = "pro" | "team";

function planRank(planTier: WorkspaceEntitlements["plan_tier"]): number {
  switch (planTier) {
    case "enterprise":
      return 4;
    case "team":
      return 3;
    case "pro":
      return 2;
    case "free":
    case "trial":
      return 1;
  }
}

function BillingActions({
  busy,
  data,
  isAdmin,
  onCheckout,
  onPortal,
}: {
  busy: boolean;
  data: WorkspaceEntitlements;
  isAdmin: boolean;
  onCheckout: (planTier: BillingPlanTier) => void;
  onPortal: () => void;
}) {
  const { t } = useI18n();
  const rank = planRank(data.plan_tier);
  if (!isAdmin)
    return <p className="text-sm text-ink-2">{t("Only workspace admins can change the plan.")}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {rank < 2 ? (
          <Button disabled={busy} onClick={() => onCheckout("pro")} type="button">
            {t("Upgrade to Pro")}
          </Button>
        ) : null}
        {rank < 3 ? (
          <Button disabled={busy} onClick={() => onCheckout("team")} type="button">
            {t("Upgrade to Team")}
          </Button>
        ) : null}
        {data.billing.polar_customer_id ? (
          <Button disabled={busy} onClick={onPortal} type="button" variant="outline">
            {t("Manage subscription")}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-ink-3">{t("Prices are shown during checkout.")}</p>
    </div>
  );
}

function BillingSectionView({
  busy,
  data,
  embedded,
  error,
  isAdmin,
  onCheckout,
  onPortal,
}: {
  busy: boolean;
  data: WorkspaceEntitlements;
  embedded: boolean;
  error: string | null;
  isAdmin: boolean;
  onCheckout: (planTier: BillingPlanTier) => void;
  onPortal: () => void;
}) {
  const { t } = useI18n();
  const rows = [
    { label: t("Plan tier"), value: data.plan_tier },
    { label: t("Status"), value: data.subscription_status },
    {
      label: t("Connected accounts"),
      value: `${data.usage.connected_accounts} / ${data.limits.connected_accounts}`,
    },
    {
      label: t("Daily publishes today"),
      value: `${data.usage.daily_publishes_today} / ${data.limits.daily_publishes}`,
    },
    {
      label: t("Storage used"),
      value: `${formatStorage(data.usage.storage_bytes)} / ${formatStorage(data.limits.storage_bytes)}`,
    },
  ];
  if (data.billing.current_period_end) {
    rows.push({
      label: t("Current period ends"),
      value: new Date(data.billing.current_period_end).toLocaleString(),
    });
  }
  return (
    <section aria-label={t("Billing")} className="flex flex-col gap-4">
      {embedded ? null : (
        <>
          <h2 className="text-xl font-semibold">{t("Billing")}</h2>
          <p className="text-sm text-ink-2">{t("Manage your workspace plan and subscription.")}</p>
        </>
      )}
      {error ? <Alert variant="destructive">{error}</Alert> : null}
      <dl className="m-0">
        {rows.map((row) => (
          <div
            key={row.label}
            className="grid grid-cols-[150px_minmax(0,1fr)] gap-4 border-b border-line py-3.5 text-sm"
          >
            <dt className="font-medium text-ink-2">{row.label}</dt>
            <dd className="m-0">{row.value}</dd>
          </div>
        ))}
      </dl>
      {data.billing.cancel_at_period_end ? (
        <p className="text-sm text-ink-2">
          {t("This subscription is set to cancel at the end of the current period.")}
        </p>
      ) : null}
      <BillingActions
        busy={busy}
        data={data}
        isAdmin={isAdmin}
        onCheckout={onCheckout}
        onPortal={onPortal}
      />
    </section>
  );
}

export function BillingSettingsSection({ embedded = false }: { embedded?: boolean }) {
  const { t } = useI18n();
  const { isAdmin, sessionScope, workspaces } = useWorkspace();
  const scope = sessionScope.workspaceId
    ? sessionScope
    : { ...sessionScope, workspaceId: workspaces[0]?.id ?? null };
  const workspaceId = scope.workspaceId;
  const query = useWorkspaceEntitlements(scope);
  const checkout = useCreateBillingCheckout(scope);
  const portal = useCreateBillingCustomerPortal(scope);

  if (workspaceId === null) return null;
  if (query.isPending) return <p className="text-sm text-ink-2">{t("Loading…")}</p>;
  if (query.isError) {
    return (
      <Alert variant="destructive">
        {errorMessage(query.error, t("Billing could not be loaded."))}
      </Alert>
    );
  }
  const data = query.data;
  if (!data || !data.billing.configured) return null;

  const mutationError = checkout.error ?? portal.error;
  return (
    <BillingSectionView
      busy={checkout.isPending || portal.isPending}
      data={data}
      embedded={embedded}
      error={mutationError ? errorMessage(mutationError, t("Billing could not be loaded.")) : null}
      isAdmin={isAdmin}
      onCheckout={(planTier) =>
        checkout.mutate(
          { planTier, workspaceId },
          { onSuccess: (result) => window.location.assign(result.checkout_url) },
        )
      }
      onPortal={() =>
        portal.mutate(workspaceId, {
          onSuccess: (result) => window.location.assign(result.customer_portal_url),
        })
      }
    />
  );
}
