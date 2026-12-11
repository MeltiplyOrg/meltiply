import { useMutation } from "@tanstack/react-query";

import { Button } from "@meltiply/ui/button";

import { useI18n } from "@/lib/i18n";
import { exitImpersonation } from "@/lib/impersonation";

export function ImpersonationBanner({ email }: { email: string }): React.ReactElement {
  const { t } = useI18n();
  const exit = useMutation({ mutationFn: exitImpersonation });

  return (
    <div
      aria-label={t("Impersonation")}
      className="shrink-0 bg-destructive pt-(--safe-area-top) text-sm font-medium text-destructive-foreground"
      role="region"
    >
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-2">
        <span className="break-all">{t("Viewing as {email}", { email })}</span>
        <Button disabled={exit.isPending} onClick={() => exit.mutate()} size="sm" variant="outline">
          {t("Exit impersonation")}
        </Button>
        {exit.isError ? <span role="alert">{t("Could not exit. Try again.")}</span> : null}
      </div>
    </div>
  );
}
