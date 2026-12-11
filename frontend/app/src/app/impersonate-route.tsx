import { useEffect, useRef } from "react";
import { useMutation } from "@tanstack/react-query";

import { authClient } from "@/lib/auth-client";
import { useI18n } from "@/lib/i18n";

// Reads the single-use token from the link and removes it from the address bar and history.
function takeLinkToken(): string {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
  window.history.replaceState(window.history.state, "", window.location.pathname);
  return token;
}

export default function ImpersonateRoute(): React.ReactElement {
  const { t } = useI18n();
  const started = useRef(false);
  const accept = useMutation({
    mutationFn: authClient.acceptImpersonation,
    // A full reload drops every cache that belonged to the previous account.
    onSuccess: () => window.location.assign("/"),
  });
  const { mutate } = accept;

  useEffect(() => {
    // The token works once, so a repeated effect must not send it again.
    if (started.current) return;
    started.current = true;
    mutate(takeLinkToken());
  }, [mutate]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-4 py-8">
      {accept.isError ? (
        <p role="alert">
          {t("This link has expired or was already used. Start again from the operator console.")}
        </p>
      ) : (
        <p role="status">{t("Opening the user's view…")}</p>
      )}
    </main>
  );
}
