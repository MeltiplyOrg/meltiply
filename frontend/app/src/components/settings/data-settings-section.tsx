import { errorMessage } from "@meltiply/domain";
import { Alert } from "@meltiply/ui/alert";
import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { useEffect, useId, useState } from "react";

import { useMeltiplyAuth } from "@/components/auth/auth-provider";
import { useWorkspace } from "@/context/workspace.context";
import { useI18n } from "@/lib/i18n";
import { useDeletion, useExportWorkspaceData } from "@/lib/queries";
import type { MyWorkspace } from "@/types";

type Deletion = ReturnType<typeof useDeletion>;

function saveJsonFile(name: string, data: object) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)]));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

function ExportBlock({ workspace }: { workspace: MyWorkspace }) {
  const { t } = useI18n();
  const { sessionScope } = useWorkspace();
  const download = useExportWorkspaceData(sessionScope);
  return (
    <section aria-label={t("Download your data")} className="flex flex-col items-start gap-3">
      <h2 className="text-(length:--font-size-ui) font-semibold">{t("Download your data")}</h2>
      <p className="text-sm text-ink-2">
        {t(
          "A JSON file with this workspace's members, brands, connected accounts, posts, media list and activity. Passwords and access tokens are not included.",
        )}
      </p>
      {download.error ? (
        <Alert variant="destructive">
          {errorMessage(download.error, t("The download failed. Try again."))}
        </Alert>
      ) : null}
      {download.data?.truncated ? (
        <Alert>{t("Some lists were too long to include in full.")}</Alert>
      ) : null}
      <Button
        disabled={download.isPending}
        onClick={() =>
          download.mutate(workspace.id, {
            onSuccess: (data) => saveJsonFile(`${workspace.slug}-export.json`, data),
          })
        }
        type="button"
        variant="outline"
      >
        {t("Download workspace data")}
      </Button>
    </section>
  );
}

function DeletionProgress({ job }: { job: NonNullable<Deletion["job"]> }) {
  const { t } = useI18n();
  const steps = [
    { done: job.steps.polar_revoked, label: t("Subscription cancelled") },
    { done: job.steps.oauth_revoked, label: t("Social accounts disconnected") },
    { done: job.steps.media_purged, label: t("Media removed") },
    { done: job.steps.database_deleted, label: t("Data erased") },
  ];
  return (
    <ul aria-label={t("Deletion progress")} className="m-0 list-none p-0 text-sm">
      {steps.map((step) => (
        <li key={step.label} className={step.done ? "text-ink" : "text-ink-3"}>
          <span aria-hidden="true">{step.done ? "✓ " : "… "}</span>
          {step.label}
        </li>
      ))}
    </ul>
  );
}

function DeletionForm({
  buttonLabel,
  deletion,
  expected,
}: {
  buttonLabel: string;
  deletion: Deletion;
  expected: string;
}) {
  const { t } = useI18n();
  const id = useId();
  const [typed, setTyped] = useState("");
  return (
    <form
      className="flex flex-col items-start gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (typed === expected) deletion.start(typed);
      }}
    >
      {deletion.error ? (
        <Alert variant="destructive">
          {errorMessage(deletion.error, t("Deletion could not be started."))}
        </Alert>
      ) : null}
      {deletion.job?.status === "failed" ? (
        <Alert variant="destructive">{t("Deletion stopped. Confirm again to continue.")}</Alert>
      ) : null}
      {deletion.job ? <DeletionProgress job={deletion.job} /> : null}
      <label className="text-sm font-medium" htmlFor={id}>
        {t("Type {word} to confirm", { word: expected })}
      </label>
      <Input
        autoComplete="off"
        disabled={deletion.running}
        id={id}
        onChange={(event) => setTyped(event.target.value)}
        value={typed}
      />
      <Button
        disabled={typed !== expected || deletion.running || deletion.done}
        type="submit"
        variant="destructive"
      >
        {buttonLabel}
      </Button>
    </form>
  );
}

function WorkspaceDeletionBlock({ workspace }: { workspace: MyWorkspace }) {
  const { t } = useI18n();
  const { isInstallationOwner, selectWorkspace, sessionScope, workspaces } = useWorkspace();
  const deletion = useDeletion(sessionScope, { kind: "workspace", workspaceId: workspace.id });
  useEffect(() => {
    if (!deletion.done) return;
    selectWorkspace(null);
    window.location.assign("/");
  }, [deletion.done, selectWorkspace]);
  return (
    <section aria-label={t("Delete workspace")} className="flex flex-col gap-3">
      <h2 className="text-(length:--font-size-ui) font-semibold">{t("Delete workspace")}</h2>
      <p className="text-sm text-ink-2">
        {t(
          "This permanently removes {name} with its posts, media and connected accounts. Any subscription is cancelled. It cannot be undone.",
          { name: workspace.name },
        )}
      </p>
      {workspace.is_personal && workspaces.length === 1 && !isInstallationOwner ? (
        <p className="text-sm text-ink-2">
          {t("This is your only workspace, so your account is deleted too.")}
        </p>
      ) : null}
      <DeletionForm
        buttonLabel={t("Delete workspace")}
        deletion={deletion}
        expected={workspace.slug}
      />
    </section>
  );
}

function AccountDeletionBlock() {
  const { t } = useI18n();
  const { isInstallationOwner, sessionScope } = useWorkspace();
  const deletion = useDeletion(sessionScope, { kind: "account" });
  useEffect(() => {
    if (deletion.done) window.location.assign("/sign-in");
  }, [deletion.done]);
  return (
    <section aria-label={t("Delete account")} className="flex flex-col gap-3">
      <h2 className="text-(length:--font-size-ui) font-semibold">{t("Delete account")}</h2>
      <p className="text-sm text-ink-2">
        {t(
          "This permanently removes your sign-in, your personal workspace and every workspace that only you belong to. Other shared workspaces stay with their members.",
        )}
      </p>
      {isInstallationOwner ? (
        <p className="text-sm text-ink-2">
          {t("Transfer installation ownership before deleting your account.")}
        </p>
      ) : (
        <DeletionForm buttonLabel={t("Delete account")} deletion={deletion} expected="DELETE" />
      )}
    </section>
  );
}

export function DataSettingsSection() {
  const { t } = useI18n();
  const { impersonating } = useMeltiplyAuth();
  const { isAdmin, user, workspaces } = useWorkspace();
  if (impersonating) {
    return (
      <p className="text-sm text-ink-2">{t("Not available while viewing as another user.")}</p>
    );
  }
  const workspace = workspaces.find((candidate) => candidate.id === user?.orgId);
  return (
    <div className="flex flex-col gap-8">
      {isAdmin && workspace ? (
        <>
          <ExportBlock workspace={workspace} />
          <WorkspaceDeletionBlock key={workspace.id} workspace={workspace} />
        </>
      ) : null}
      <AccountDeletionBlock />
    </div>
  );
}
