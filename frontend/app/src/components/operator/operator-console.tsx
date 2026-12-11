import { errorMessage } from "@meltiply/domain";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import React, { useState } from "react";

import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";

import { useI18n } from "@/lib/i18n";
import { getPublicEnv, isOperatorHostName } from "@/lib/env";
import {
  banOperatorUser,
  impersonateOperatorUser,
  inspectOperatorUser,
  searchOperatorUsers,
  searchOperatorWorkspaces,
  unbanOperatorUser,
  type OperatorUserDetail,
  type OperatorUserSearchResponse,
  type OperatorWorkspaceSearchResponse,
} from "@/lib/operator-api";

import { OperatorAuditSection } from "./operator-audit-section";
import { ReasonAction } from "./operator-shared";

export function OperatorHostGate({
  children,
  hostname,
}: {
  children: React.ReactNode;
  hostname?: string;
}) {
  const host = hostname ?? globalThis.location?.hostname ?? "";
  if (!isOperatorHostName(host, getPublicEnv().OPERATOR_HOSTNAME)) return null;
  return <>{children}</>;
}

export { OperatorWorkspaceDetailPage } from "./operator-workspace-detail";

function UserResultsSection({ query }: { query: UseQueryResult<OperatorUserSearchResponse> }) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-2" aria-label={t("Users")}>
      <h2 className="text-base font-semibold">{t("Users")}</h2>
      {query.isPending ? <p>{t("Loading…")}</p> : null}
      {query.isError ? <p role="alert">{errorMessage(query.error, "")}</p> : null}
      {query.data && query.data.users.length === 0 ? <p>{t("No results found.")}</p> : null}
      <ul className="flex flex-col gap-1">
        {(query.data?.users ?? []).map((user) => (
          <li key={user.id}>
            <Link
              className="text-primary underline"
              params={{ userId: user.id }}
              to="/operator/users/$userId"
            >
              {user.display_name ?? user.email}
            </Link>{" "}
            ({user.email}) — {user.status}
          </li>
        ))}
      </ul>
    </section>
  );
}

function WorkspaceResultsSection({
  query,
}: {
  query: UseQueryResult<OperatorWorkspaceSearchResponse>;
}) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-2" aria-label={t("Workspaces")}>
      <h2 className="text-base font-semibold">{t("Workspaces")}</h2>
      {query.isPending ? <p>{t("Loading…")}</p> : null}
      {query.isError ? <p role="alert">{errorMessage(query.error, "")}</p> : null}
      {query.data && query.data.workspaces.length === 0 ? <p>{t("No results found.")}</p> : null}
      <ul className="flex flex-col gap-1">
        {(query.data?.workspaces ?? []).map((workspace) => (
          <li key={workspace.id}>
            <Link
              className="text-primary underline"
              params={{ workspaceId: workspace.id }}
              to="/operator/workspaces/$workspaceId"
            >
              {workspace.name}
            </Link>{" "}
            ({workspace.slug}) — {workspace.plan_tier}, {workspace.status}
          </li>
        ))}
      </ul>
    </section>
  );
}

function UserWorkspacesSection({ user }: { user: OperatorUserDetail }) {
  const { t } = useI18n();
  return (
    <section aria-label={t("Workspaces")} className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t("Workspaces")}</h2>
      <ul className="flex flex-col gap-1 text-sm">
        {user.workspaces.map((workspace) => (
          <li key={workspace.id}>
            <Link
              className="text-primary underline"
              params={{ workspaceId: workspace.id }}
              to="/operator/workspaces/$workspaceId"
            >
              {workspace.name}
            </Link>{" "}
            ({workspace.slug}) — {workspace.role}, {workspace.plan_tier},{" "}
            {workspace.publishing_frozen ? t("Publishing frozen") : t("Active")}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function OperatorSearchPage() {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const [submitted, setSubmitted] = useState("");
  const usersQuery = useQuery({
    enabled: submitted.length > 0,
    queryFn: ({ signal }) => searchOperatorUsers({ q: submitted }, signal),
    queryKey: ["operator", "user-search", submitted],
  });
  const workspacesQuery = useQuery({
    enabled: submitted.length > 0,
    queryFn: ({ signal }) => searchOperatorWorkspaces({ q: submitted }, signal),
    queryKey: ["operator", "workspace-search", submitted],
  });

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8">
      <h1 className="text-xl font-semibold">{t("Operator Console")}</h1>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setSubmitted(draft.trim());
        }}
      >
        <Input
          aria-label={t("Search by email, ID, or social handle.")}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t("Search by email, ID, or social handle.")}
          value={draft}
        />
        <Button type="submit">{t("Search")}</Button>
      </form>
      {submitted.length > 0 ? (
        <>
          <UserResultsSection query={usersQuery} />
          <WorkspaceResultsSection query={workspacesQuery} />
        </>
      ) : null}
    </main>
  );
}

function UserActionsSection({
  banned,
  onDone,
  userId,
}: {
  banned: boolean;
  onDone: () => Promise<void>;
  userId: string;
}) {
  const { t } = useI18n();
  const banMutation = useMutation({
    mutationFn: (reason: string) => banOperatorUser(userId, reason),
    onSuccess: onDone,
  });
  const unbanMutation = useMutation({
    mutationFn: (reason: string) => unbanOperatorUser(userId, reason),
    onSuccess: onDone,
  });
  const impersonateMutation = useMutation({
    mutationFn: (reason: string) => impersonateOperatorUser(userId, reason),
    onSuccess: ({ handoff_url: handoffUrl }) => {
      // Same tab, so Exit lands the operator back here.
      if (handoffUrl) window.location.assign(handoffUrl);
    },
  });
  const error = banMutation.error ?? unbanMutation.error ?? impersonateMutation.error;

  return (
    <section aria-label={t("Operator actions")} className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t("Operator actions")}</h2>
      {error ? <p role="alert">{errorMessage(error, "")}</p> : null}
      {banned ? (
        <ReasonAction
          busy={unbanMutation.isPending}
          label={t("Unban user")}
          onConfirm={(reason) => unbanMutation.mutate(reason)}
        />
      ) : (
        <>
          <ReasonAction
            busy={banMutation.isPending}
            label={t("Ban user")}
            onConfirm={(reason) => banMutation.mutate(reason)}
          />
          <ReasonAction
            busy={impersonateMutation.isPending}
            label={t("View as user")}
            onConfirm={(reason) => impersonateMutation.mutate(reason)}
          />
        </>
      )}
    </section>
  );
}

export function OperatorUserDetailPage({ userId }: { userId: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<string | null>(null);
  const detailQuery = useQuery({
    queryFn: ({ signal }) => inspectOperatorUser(userId, signal),
    queryKey: ["operator", "user", userId],
  });
  const invalidateUser = async () => {
    setFeedback(t("Done"));
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["operator", "user", userId] }),
      queryClient.invalidateQueries({ queryKey: ["operator", "audit"] }),
    ]);
  };
  if (detailQuery.isPending) return <p>{t("Loading…")}</p>;
  if (detailQuery.isError) return <p role="alert">{errorMessage(detailQuery.error, "")}</p>;
  const user = detailQuery.data;

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8">
      <h1 className="text-xl font-semibold">{t("User details")}</h1>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="font-medium">{t("Name")}</dt>
        <dd>{user.display_name ?? user.email}</dd>
        <dt className="font-medium">{t("Email")}</dt>
        <dd>{user.email}</dd>
        <dt className="font-medium">{t("Status")}</dt>
        <dd>{user.status}</dd>
        <dt className="font-medium">{t("Member since")}</dt>
        <dd>{new Date(user.created_at).toLocaleString()}</dd>
        {user.banned_reason ? (
          <>
            <dt className="font-medium">{t("Reason (required)")}</dt>
            <dd>{user.banned_reason}</dd>
          </>
        ) : null}
      </dl>
      {feedback ? (
        <p role="status" className="text-sm font-medium">
          {feedback}
        </p>
      ) : null}
      <UserActionsSection
        banned={user.status === "banned"}
        onDone={invalidateUser}
        userId={userId}
      />
      <UserWorkspacesSection user={user} />
      <OperatorAuditSection userId={userId} />
    </main>
  );
}
