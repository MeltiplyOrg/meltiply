import { errorMessage } from "@meltiply/domain";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meltiply/ui/select";
import { Switch } from "@meltiply/ui/switch";
import { Textarea } from "@meltiply/ui/textarea";

import { useI18n } from "@/lib/i18n";
import {
  inspectOperatorWorkspace,
  setOperatorPublishingFrozen,
  setOperatorWorkspaceOverrides,
  suspendOperatorWorkspace,
  unsuspendOperatorWorkspace,
  type OperatorSetOverridesRequest,
} from "@/lib/operator-api";

import { OperatorAuditSection } from "./operator-audit-section";
import { ReasonAction } from "./operator-shared";
import { ListsSection, UsageSection } from "./operator-workspace-sections";

const planTiers = ["free", "trial", "pro", "team", "enterprise"] as const;

function isPlanTier(value: string): value is (typeof planTiers)[number] {
  return (planTiers as readonly string[]).includes(value);
}

function parseLimit(value: string): number | null | undefined {
  if (value.trim().length === 0) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function NumericOverrideField({
  clear,
  id,
  label,
  onClearChange,
  onValueChange,
  value,
}: {
  clear: boolean;
  id: string;
  label: string;
  onClearChange: (clear: boolean) => void;
  onValueChange: (value: string) => void;
  value: string;
}) {
  const { t } = useI18n();
  return (
    <>
      <label className="text-sm font-medium" htmlFor={id}>
        {label}
      </label>
      <Input
        id={id}
        min={0}
        onChange={(event) => onValueChange(event.target.value)}
        step={1}
        type="number"
        value={value}
      />
      <div className="flex items-center gap-2 text-sm">
        <Switch aria-label={t("Clear override")} checked={clear} onCheckedChange={onClearChange} />
        {t("Clear override")}
      </div>
    </>
  );
}

interface OverridesDraft {
  accounts: number | null | undefined;
  daily: number | null | undefined;
  planTier: string;
  reason: string;
  storage: number | null | undefined;
}

function buildOverridesBody(draft: OverridesDraft): OperatorSetOverridesRequest | null {
  const reason = draft.reason.trim();
  if (
    reason.length === 0 ||
    reason.length > 500 ||
    draft.accounts === null ||
    draft.daily === null ||
    draft.storage === null
  ) {
    return null;
  }
  const body: OperatorSetOverridesRequest = { reason };
  if (isPlanTier(draft.planTier)) {
    body.plan_tier = draft.planTier;
  }
  if (draft.accounts !== undefined) body.max_connected_accounts = draft.accounts;
  if (draft.daily !== undefined) body.max_daily_publishes = draft.daily;
  if (draft.storage !== undefined) body.max_storage_bytes = draft.storage;
  return body;
}

function PlanTierSelect({ onChange, value }: { onChange: (value: string) => void; value: string }) {
  const { t } = useI18n();
  return (
    <Select onValueChange={(next) => onChange(next === "none" ? "" : next)} value={value}>
      <SelectTrigger aria-label={t("Plan tier override")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="none">{t("None")}</SelectItem>
        {["free", "trial", "pro", "team", "enterprise"].map((tier) => (
          <SelectItem key={tier} value={tier}>
            {tier}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function OverridesLimitsFields({
  clearAccounts,
  clearDaily,
  clearStorage,
  maxAccounts,
  maxDaily,
  maxStorage,
  onClearAccountsChange,
  onClearDailyChange,
  onClearStorageChange,
  onMaxAccountsChange,
  onMaxDailyChange,
  onMaxStorageChange,
}: {
  clearAccounts: boolean;
  clearDaily: boolean;
  clearStorage: boolean;
  maxAccounts: string;
  maxDaily: string;
  maxStorage: string;
  onClearAccountsChange: (value: boolean) => void;
  onClearDailyChange: (value: boolean) => void;
  onClearStorageChange: (value: boolean) => void;
  onMaxAccountsChange: (value: string) => void;
  onMaxDailyChange: (value: string) => void;
  onMaxStorageChange: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <NumericOverrideField
        clear={clearAccounts}
        id="operator-max-accounts"
        label={t("Max connected accounts")}
        onClearChange={onClearAccountsChange}
        onValueChange={onMaxAccountsChange}
        value={maxAccounts}
      />
      <NumericOverrideField
        clear={clearDaily}
        id="operator-max-daily"
        label={t("Max daily publishes")}
        onClearChange={onClearDailyChange}
        onValueChange={onMaxDailyChange}
        value={maxDaily}
      />
      <NumericOverrideField
        clear={clearStorage}
        id="operator-max-storage"
        label={t("Max storage bytes")}
        onClearChange={onClearStorageChange}
        onValueChange={onMaxStorageChange}
        value={maxStorage}
      />
    </>
  );
}

function OverridesReasonField({
  onChange,
  showError,
  value,
}: {
  onChange: (value: string) => void;
  showError: boolean;
  value: string;
}) {
  const { t } = useI18n();
  return (
    <>
      <label className="text-sm font-medium" htmlFor="operator-override-reason">
        {t("Reason (required)")}
      </label>
      <Textarea
        id="operator-override-reason"
        maxLength={500}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      />
      {showError ? (
        <p className="text-sm text-destructive" role="alert">
          {t("Check the override values.")}
        </p>
      ) : null}
    </>
  );
}

function OverridesPanel({
  onDone,
  workspaceId,
}: {
  onDone: () => Promise<void>;
  workspaceId: string;
}) {
  const { t } = useI18n();
  const [planTier, setPlanTier] = useState("");
  const [maxAccounts, setMaxAccounts] = useState("");
  const [maxDaily, setMaxDaily] = useState("");
  const [maxStorage, setMaxStorage] = useState("");
  const [clearAccounts, setClearAccounts] = useState(false);
  const [clearDaily, setClearDaily] = useState(false);
  const [clearStorage, setClearStorage] = useState(false);
  const [reason, setReason] = useState("");
  const [showError, setShowError] = useState(false);
  const overridesMutation = useMutation({
    mutationFn: (body: OperatorSetOverridesRequest) =>
      setOperatorWorkspaceOverrides(workspaceId, body),
    onSuccess: onDone,
  });

  const submit = () => {
    const body = buildOverridesBody({
      accounts: clearAccounts ? null : parseLimit(maxAccounts),
      daily: clearDaily ? null : parseLimit(maxDaily),
      planTier,
      reason,
      storage: clearStorage ? null : parseLimit(maxStorage),
    });
    if (body === null) {
      setShowError(true);
      return;
    }
    setShowError(false);
    overridesMutation.mutate(body);
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas p-3">
      <h3 className="text-sm font-semibold">{t("Apply quota overrides")}</h3>
      <PlanTierSelect onChange={setPlanTier} value={planTier === "" ? "none" : planTier} />
      <OverridesLimitsFields
        clearAccounts={clearAccounts}
        clearDaily={clearDaily}
        clearStorage={clearStorage}
        maxAccounts={maxAccounts}
        maxDaily={maxDaily}
        maxStorage={maxStorage}
        onClearAccountsChange={setClearAccounts}
        onClearDailyChange={setClearDaily}
        onClearStorageChange={setClearStorage}
        onMaxAccountsChange={setMaxAccounts}
        onMaxDailyChange={setMaxDaily}
        onMaxStorageChange={setMaxStorage}
      />
      <OverridesReasonField
        onChange={(value) => {
          setReason(value);
          setShowError(false);
        }}
        showError={showError}
        value={reason}
      />
      {overridesMutation.isError ? (
        <p role="alert">{errorMessage(overridesMutation.error, "")}</p>
      ) : null}
      <Button disabled={overridesMutation.isPending} onClick={submit} type="button">
        {t("Apply")}
      </Button>
    </div>
  );
}

async function invalidateWorkspaceQueries(
  queryClient: QueryClient,
  workspaceId: string,
  onDone: () => void,
) {
  onDone();
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["operator", "workspace", workspaceId] }),
    queryClient.invalidateQueries({ queryKey: ["operator", "audit"] }),
  ]);
}

export function OperatorWorkspaceDetailPage({ workspaceId }: { workspaceId: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<string | null>(null);
  const detailQuery = useQuery({
    queryFn: ({ signal }) => inspectOperatorWorkspace(workspaceId, signal),
    queryKey: ["operator", "workspace", workspaceId],
  });
  const invalidate = () =>
    invalidateWorkspaceQueries(queryClient, workspaceId, () => setFeedback(t("Done")));
  const suspendMutation = useMutation({
    mutationFn: (reason: string) => suspendOperatorWorkspace(workspaceId, reason),
    onSuccess: invalidate,
  });
  const unsuspendMutation = useMutation({
    mutationFn: (reason: string) => unsuspendOperatorWorkspace(workspaceId, reason),
    onSuccess: invalidate,
  });
  const freezeMutation = useMutation({
    mutationFn: ({ frozen, reason }: { frozen: boolean; reason: string }) =>
      setOperatorPublishingFrozen(workspaceId, frozen, reason),
    onSuccess: invalidate,
  });

  if (detailQuery.isPending) return <p>{t("Loading…")}</p>;
  if (detailQuery.isError) return <p role="alert">{errorMessage(detailQuery.error, "")}</p>;
  const workspace = detailQuery.data;
  const { entitlements } = workspace;

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8">
      <h1 className="text-xl font-semibold">{t("Workspace details")}</h1>
      <p className="text-sm">
        {workspace.name} ({workspace.slug})
      </p>
      {feedback ? (
        <p role="status" className="text-sm font-medium">
          {feedback}
        </p>
      ) : null}
      <UsageSection workspace={workspace} />
      <section aria-label={t("Operator actions")} className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("Operator actions")}</h2>
        {suspendMutation.isError ? (
          <p role="alert">{errorMessage(suspendMutation.error, "")}</p>
        ) : null}
        {unsuspendMutation.isError ? (
          <p role="alert">{errorMessage(unsuspendMutation.error, "")}</p>
        ) : null}
        {freezeMutation.isError ? (
          <p role="alert">{errorMessage(freezeMutation.error, "")}</p>
        ) : null}
        {entitlements.status === "suspended" ? (
          <ReasonAction
            busy={unsuspendMutation.isPending}
            label={t("Unsuspend workspace")}
            onConfirm={(reason) => unsuspendMutation.mutate(reason)}
          />
        ) : (
          <ReasonAction
            busy={suspendMutation.isPending}
            label={t("Suspend workspace")}
            onConfirm={(reason) => suspendMutation.mutate(reason)}
          />
        )}
        <ReasonAction
          busy={freezeMutation.isPending}
          label={entitlements.publishing_frozen ? t("Unfreeze publishing") : t("Freeze publishing")}
          onConfirm={(reason) =>
            freezeMutation.mutate({ frozen: !entitlements.publishing_frozen, reason })
          }
        />
        <OverridesPanel onDone={invalidate} workspaceId={workspaceId} />
      </section>
      <ListsSection workspace={workspace} />
      <OperatorAuditSection workspaceId={workspaceId} />
    </main>
  );
}
