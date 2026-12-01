import { errorMessage } from "@meltiply/domain";
import React, { useEffect, useRef, useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { Alert } from "@meltiply/ui/alert";
import {
  CenterAlertDialog,
  CenterAlertDialogAction,
  CenterAlertDialogCancel,
  CenterAlertDialogContent,
  CenterAlertDialogDescription,
  CenterAlertDialogFooter,
  CenterAlertDialogHeader,
  CenterAlertDialogTitle,
} from "@meltiply/ui/center-alert-dialog";
import { useMeltiplyAuth } from "./auth-provider";
import { authClient } from "@/lib/auth-client";
import { useI18n } from "@/lib/i18n";

function searchKey(search: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(search)
      .sort()
      .map((key) => [key, search[key]]),
  );
}

export function AccountSecurity(): React.ReactElement {
  const { user, signOut } = useMeltiplyAuth();
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [code, setCode] = useState("");
  const [enrollment, setEnrollment] = useState<{ totpURI?: string; backupCodes?: string[] } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false);
  const signingOut = useRef(false);
  const departureBlocked = busy || enrollment !== null;
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      departureBlocked &&
      !signingOut.current &&
      (current.pathname !== next.pathname || searchKey(current.search) !== searchKey(next.search)),
    enableBeforeUnload: departureBlocked,
    withResolver: true,
  });
  useEffect(() => {
    if (blocker.status === "blocked" && !departureBlocked) blocker.reset();
  }, [blocker, departureBlocked]);

  const signOutAfterSecurityChange = async () => {
    signingOut.current = true;
    if (blocker.status === "blocked") blocker.reset();
    await signOut();
  };

  const act = async (
    action: "enable" | "disable" | "generate-backup-codes" | "confirm" | "password" | "cancel",
  ) => {
    if (busy) return;
    if (!password) {
      setError(t("Enter your current password to continue."));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (action === "confirm") {
        await authClient.verifySecondFactor(code.trim());
        await signOutAfterSecurityChange();
      } else if (action === "password") {
        await authClient.changePassword({ currentPassword: password, newPassword });
        await signOutAfterSecurityChange();
      } else {
        const result = await authClient.manageTwoFactor(
          action === "cancel" ? "disable" : action,
          password,
        );
        if (action === "disable" || action === "cancel") {
          setEnrollment(null);
          await signOutAfterSecurityChange();
        } else setEnrollment(result);
      }
    } catch (cause) {
      setError(errorMessage(cause, t("Could not update account security.")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={t("Account security")} className="space-y-5">
      <p className="text-sm text-ink-2">
        {t(
          "Protect the only account for this installation. Changes to your password or authenticator sign out previous sessions.",
        )}
      </p>
      {error && <Alert variant="destructive">{error}</Alert>}
      {blocker.status === "blocked" && (
        <Alert variant="destructive">
          {t("Finish or cancel the current security action before leaving this section.")}
        </Alert>
      )}
      <div className="space-y-5">
        <div className="space-y-2">
          <label htmlFor="security-password" className="text-sm font-medium text-ink">
            {t("Current password")}
          </label>
          <Input
            id="security-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={busy}
          />
        </div>
        {enrollment ? (
          <div className="space-y-4">
            {enrollment.totpURI && (
              <div className="space-y-2">
                <label htmlFor="authenticator-uri" className="text-sm font-medium text-ink">
                  {t("Authenticator setup key")}
                </label>
                <Input
                  id="authenticator-uri"
                  readOnly
                  value={new URL(enrollment.totpURI).searchParams.get("secret") ?? ""}
                />
                <p className="text-xs text-ink-2">
                  {t(
                    "Add a time-based account named Meltiply in your authenticator using this key. Keep it secret.",
                  )}
                </p>
              </div>
            )}
            <div className="space-y-2">
              <h3 className="text-sm font-medium text-ink">{t("Save your backup codes")}</h3>
              <p className="text-xs text-ink-2">
                {t(
                  "Store these somewhere safe before continuing. Each code works once. New codes invalidate the previous set.",
                )}
              </p>
              <pre className="select-text rounded-control border border-line bg-inset p-3 font-mono text-sm text-ink">
                {enrollment.backupCodes?.join("\n")}
              </pre>
            </div>
            {enrollment.totpURI ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void act("confirm");
                }}
                className="space-y-3"
              >
                <label htmlFor="enrollment-code" className="text-sm font-medium text-ink">
                  {t("Authenticator code")}
                </label>
                <Input
                  id="enrollment-code"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  required
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  disabled={busy}
                />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={busy}>
                    {t("I saved my codes — verify")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      void act("cancel");
                    }}
                  >
                    {t("Cancel enrollment")}
                  </Button>
                </div>
              </form>
            ) : (
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  signOutAfterSecurityChange().catch(() => {
                    setError(
                      t("Could not confirm server sign-out. Sign in again to check your sessions."),
                    );
                  });
                }}
              >
                {t("I saved my codes")}
              </Button>
            )}
          </div>
        ) : (
          <>
            <section className="space-y-3 border-t border-line pt-4">
              <h3 className="text-sm font-medium text-ink">{t("Two-factor authentication")}</h3>
              <p className="text-sm text-ink-2">
                {user?.twoFactorEnabled
                  ? t(
                      "An authenticator code is required at sign-in. Use a backup code if you lose your authenticator.",
                    )
                  : t(
                      "Add an authenticator app and save recovery codes before enabling this extra sign-in check.",
                    )}
              </p>
              {user?.twoFactorEnabled ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      void act("generate-backup-codes");
                    }}
                  >
                    {t("Replace backup codes")}
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={busy}
                    onClick={() => {
                      if (!password) {
                        setError(t("Enter your current password to continue."));
                        return;
                      }
                      setError(null);
                      setConfirmDisableOpen(true);
                    }}
                  >
                    {t("Disable two-factor")}
                  </Button>
                </div>
              ) : (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    void act("enable");
                  }}
                >
                  {t("Set up authenticator")}
                </Button>
              )}
            </section>
            <form
              className="space-y-3 border-t border-line pt-4"
              onSubmit={(event) => {
                event.preventDefault();
                void act("password");
              }}
            >
              <label htmlFor="security-new-password" className="text-sm font-medium text-ink">
                {t("New password")}
              </label>
              <Input
                id="security-new-password"
                type="password"
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                required
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                disabled={busy}
              />
              <Button type="submit" disabled={busy}>
                {t("Change password and sign out")}
              </Button>
            </form>
          </>
        )}
      </div>
      <CenterAlertDialog
        open={confirmDisableOpen}
        onOpenChange={(open) => !busy && setConfirmDisableOpen(open)}
      >
        <CenterAlertDialogContent>
          <CenterAlertDialogHeader>
            <CenterAlertDialogTitle>{t("Disable two-factor")}</CenterAlertDialogTitle>
            <CenterAlertDialogDescription>
              {t(
                "Protect the only account for this installation. Changes to your password or authenticator sign out previous sessions.",
              )}
            </CenterAlertDialogDescription>
          </CenterAlertDialogHeader>
          <CenterAlertDialogFooter>
            <CenterAlertDialogCancel disabled={busy}>{t("Cancel")}</CenterAlertDialogCancel>
            <CenterAlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                setConfirmDisableOpen(false);
                void act("disable");
              }}
            >
              {t("Disable two-factor")}
            </CenterAlertDialogAction>
          </CenterAlertDialogFooter>
        </CenterAlertDialogContent>
      </CenterAlertDialog>
    </section>
  );
}
