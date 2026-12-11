import { errorMessage } from "@meltiply/domain";
import { useQuery } from "@tanstack/react-query";

import { useI18n } from "@/lib/i18n";
import { listOperatorAuditEntries } from "@/lib/operator-api";

export function OperatorAuditSection({
  userId,
  workspaceId,
}: {
  userId?: string;
  workspaceId?: string;
}) {
  const { t } = useI18n();
  const query = useQuery({
    queryFn: ({ signal }) => listOperatorAuditEntries({ limit: 20, userId, workspaceId }, signal),
    queryKey: ["operator", "audit", userId ?? "", workspaceId ?? ""],
  });

  return (
    <section aria-label={t("Audit log")} className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t("Audit log")}</h2>
      {query.isPending ? <p>{t("Loading audit entries…")}</p> : null}
      {query.isError ? <p role="alert">{errorMessage(query.error, "")}</p> : null}
      {query.data && query.data.entries.length === 0 ? (
        <p className="text-sm">{t("No audit entries yet.")}</p>
      ) : null}
      <ul className="flex flex-col gap-1 text-sm">
        {(query.data?.entries ?? []).map((entry) => (
          <li key={entry.id}>
            {entry.action} — {entry.actor.email} — {entry.reason} (
            {new Date(entry.created_at).toLocaleString()})
          </li>
        ))}
      </ul>
    </section>
  );
}
