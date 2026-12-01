import { useEffect, useState } from "react";

import { Alert } from "@meltiply/ui/alert";
import { Button } from "@meltiply/ui/button";

import {
  runtimeStatusDetailFrom,
  runtimeStatusEvent,
  type RuntimeStatusDetail,
} from "@/lib/runtime-events";
import { useI18n } from "@/lib/i18n";

const titles: Record<RuntimeStatusDetail["kind"], string> = {
  "active-organization": "Choose an organization",
  "auth-expired": "Your session expired",
  maintenance: "Meltiply is temporarily unavailable",
  offline: "You are offline",
  recoverable: "Meltiply could not refresh this view",
};

export function RuntimeStatus(): React.ReactElement | null {
  const [status, setStatus] = useState<RuntimeStatusDetail | null>(null);
  const { t } = useI18n();

  useEffect(() => {
    const onRuntimeStatus = (event: Event) => {
      setStatus(runtimeStatusDetailFrom(event));
    };
    const onOffline = () =>
      setStatus({
        kind: "offline",
        message: "Changes are paused until your connection returns.",
      });
    const onOnline = () => setStatus((current) => (current?.kind === "offline" ? null : current));

    window.addEventListener(runtimeStatusEvent, onRuntimeStatus);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    if (!navigator.onLine) onOffline();

    return () => {
      window.removeEventListener(runtimeStatusEvent, onRuntimeStatus);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  if (!status) return null;

  const action =
    status.kind === "auth-expired" ? { href: "/sign-in", label: "Sign in again" } : null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-50 flex justify-center px-4">
      <Alert
        variant={status.kind === "offline" ? "default" : "destructive"}
        role={status.kind === "offline" ? "status" : "alert"}
        aria-live={status.kind === "offline" ? "polite" : "assertive"}
        className="pointer-events-auto w-full max-w-2xl flex-wrap items-center gap-x-4 gap-y-2 shadow-card"
      >
        <div className="min-w-0 flex-1">
          <p className="font-medium">{t(titles[status.kind])}</p>
          <p className={status.kind === "offline" ? "text-ink-2" : undefined}>
            {t(status.message)}
          </p>
        </div>
        {action && (
          <Button asChild variant="outline" size="sm">
            <a href={action.href}>{t(action.label)}</a>
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={() => setStatus(null)}>
          {t("Dismiss")}
        </Button>
      </Alert>
    </div>
  );
}
