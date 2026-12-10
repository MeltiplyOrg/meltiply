import { errorMessage } from "@meltiply/domain";
import React, { useEffect, useRef, useState } from "react";
import { useSearchParamsState } from "@/lib/navigation";
import type { SignInSearch } from "@/lib/sign-in-search";
import { useNavigate } from "@tanstack/react-router";
import { QueryClientContext } from "@tanstack/react-query";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { BrandMark } from "@meltiply/ui/brand-mark";
import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { MeasuredSkeleton } from "@meltiply/ui/measured-skeleton";
import { SignInSample } from "./sign-in-sample";
import { Alert } from "@meltiply/ui/alert";
import { authClient, type DeploymentMode } from "@/lib/auth-client";
import { clearQueryCacheForCredentialTransition } from "@/lib/auth-session";
import { localDevOwnerSignIn } from "@/lib/dev-sign-in";
import { isDevMode } from "@/lib/env";
import { useI18n } from "@/lib/i18n";
import {
  clearSetupDraft,
  readSetupDraft,
  writeSetupDraft,
} from "@/components/onboarding/setup-draft";

export interface SignInFormProps {
  onSuccess?: () => void;
  redirectTo?: string;
  search?: SignInSearch;
}

type Mode =
  | "loading"
  | "unavailable"
  | "setup"
  | "signup"
  | "verify"
  | "signin"
  | "recovery"
  | "reset"
  | "factor";

function useOwnerEntry({ onSuccess, redirectTo = "/posts", search = {} }: SignInFormProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const queryClient = React.useContext(QueryClientContext);
  const [, setParams] = useSearchParamsState();
  const [resetToken] = useState(() => search.token ?? null);
  const [linkError] = useState(() => search.error === true);
  const [mode, setMode] = useState<Mode>("loading");
  const [deploymentMode, setDeploymentMode] = useState<DeploymentMode>("selfhost");
  const [draft] = useState(readSetupDraft);
  const [email, setEmail] = useState(() => draft?.email ?? "");
  const [name, setName] = useState(() => draft?.name ?? "");
  const [password, setPassword] = useState("");
  const [setupSecret, setSetupSecret] = useState("");
  const [workspaceNameDraft, setWorkspaceNameDraft] = useState(() => ({
    touched: Boolean(draft?.workspaceName),
    value: draft?.workspaceName ?? "",
  }));
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(() =>
    search.verified === true && !linkError ? t("Email verified. Sign in to continue.") : null,
  );
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [resendCooldown, setResendCooldown] = useState({ email: "", readyAt: 0 });
  const [resendNow, setResendNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    authClient
      .setupStatus()
      .then((status) => {
        if (!cancelled) {
          setDeploymentMode(status.deploymentMode);
          const initialMode: Mode = resetToken
            ? "reset"
            : status.deploymentMode === "cloud"
              ? "signin"
              : !status.initialized
                ? "setup"
                : "signin";
          setMode(initialMode);
          if (initialMode === "signin" && isDevMode()) {
            setEmail((current) => current || localDevOwnerSignIn.email);
            setPassword((current) => current || localDevOwnerSignIn.password);
          }
          setError(
            linkError
              ? "This link is invalid or expired. Request a new verification or password reset link."
              : null,
          );
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setMode("unavailable");
          setError(errorMessage(cause, "Could not check installation status."));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, resetToken, linkError]);

  useEffect(() => {
    if (search.token) setParams({}, { replace: true });
  }, [search.token, setParams]);

  useEffect(() => {
    if (mode !== "setup" && mode !== "signup") return;
    writeSetupDraft({
      email,
      name,
      workspaceName: workspaceNameDraft.touched ? workspaceNameDraft.value : "",
    });
  }, [email, mode, name, workspaceNameDraft]);

  useEffect(() => {
    if (resendCooldown.readyAt <= Date.now()) return;
    const id = setInterval(() => {
      const current = Date.now();
      setResendNow(current);
      if (current >= resendCooldown.readyAt) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [resendCooldown]);

  const complete = () => {
    if (queryClient) clearQueryCacheForCredentialTransition(queryClient);
    if (onSuccess) onSuccess();
    else void navigate({ href: redirectTo, replace: true });
  };

  const switchTo = (next: Mode) => {
    setMode(next);
    setError(null);
    setNotice(null);
  };

  const backToSignIn = () => {
    setCode("");
    switchTo("signin");
  };

  const derivedLabel = (name.trim() || email.trim().split("@")[0] || "Meltiply").slice(0, 180);
  const derivedWorkspaceName = t("{name}'s workspace", { name: derivedLabel });
  const chosenWorkspaceName = workspaceNameDraft.touched ? workspaceNameDraft.value.trim() : "";
  const workspaceNameValue = workspaceNameDraft.touched
    ? workspaceNameDraft.value
    : derivedWorkspaceName;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "setup" || mode === "signup") {
        const result = await authClient.signUpEmail({
          name: name.trim(),
          email: email.trim(),
          password,
          ...(mode === "setup"
            ? {
                setupSecret,
                ...(chosenWorkspaceName ? { workspaceName: chosenWorkspaceName } : {}),
              }
            : {}),
        });
        setSetupSecret("");
        setPassword("");
        clearSetupDraft();
        if (result.token) complete();
        else if (mode === "signup") setMode("verify");
        else {
          setMode("signin");
          setNotice(
            t("Owner account created. Check your email to verify your address, then sign in."),
          );
        }
      } else if (mode === "recovery") {
        await authClient.requestPasswordReset({ email: email.trim() });
        setNotice(
          deploymentMode === "cloud"
            ? t(
                "If this address belongs to your account, a password reset link will arrive by email.",
              )
            : t(
                "If this address belongs to the owner, a password reset link will arrive by email.",
              ),
        );
      } else if (mode === "reset" && resetToken) {
        await authClient.resetPassword({ token: resetToken, newPassword: password });
        setPassword("");
        setMode("signin");
        setNotice(t("Password updated. Sign in again with your new password."));
      } else if (mode === "factor") {
        await authClient.verifySecondFactor(code.trim(), backup);
        setCode("");
        complete();
      } else {
        const result = await authClient.signInEmail({ email: email.trim(), password });
        setPassword("");
        if (result.twoFactorRedirect) setMode("factor");
        else complete();
      }
    } catch (cause) {
      setError(errorMessage(cause, t("Authentication failed. Please try again.")));
      if (mode === "setup") {
        try {
          if ((await authClient.setupStatus()).initialized) {
            setMode("signin");
            setSetupSecret("");
            setPassword("");
            setNotice(
              t(
                "This installation now has an owner. Sign in, or resend verification if this is your account.",
              ),
            );
          }
        } catch {
          return;
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    if (!email.trim()) {
      setError(t("Enter your email address first."));
      return;
    }
    if (resendCooldown.email === email.trim() && Date.now() < resendCooldown.readyAt) return;
    setBusy(true);
    setError(null);
    try {
      await authClient.resendVerification(email.trim());
      setResendCooldown({ email: email.trim(), readyAt: Date.now() + 30_000 });
      setResendNow(Date.now());
      setNotice(t("If verification is needed, a new link will arrive by email."));
    } catch (cause) {
      setError(errorMessage(cause, t("Could not send a verification link.")));
    } finally {
      setBusy(false);
    }
  };

  const heading =
    mode === "setup"
      ? t("Make this workspace yours.")
      : mode === "signup"
        ? t("Create your account.")
        : mode === "verify"
          ? t("Check your email.")
          : mode === "recovery"
            ? t("Recover your access.")
            : mode === "reset"
              ? t("Choose a new password.")
              : mode === "factor"
                ? t("One more security check.")
                : t("Welcome back.");
  return {
    mode,
    deploymentMode,
    setMode,
    email,
    setEmail,
    name,
    setName,
    password,
    setPassword,
    setupSecret,
    setSetupSecret,
    workspaceName: workspaceNameDraft.touched ? workspaceNameDraft.value : "",
    setWorkspaceName: (value: string) => {
      setWorkspaceNameDraft({ touched: true, value });
    },
    workspaceNameValue,
    code,
    setCode,
    backup,
    setBackup,
    error,
    setError,
    notice,
    busy,
    setAttempt,
    heading,
    submit,
    resend,
    resendCoolingDown: resendCooldown.email === email.trim() && resendNow < resendCooldown.readyAt,
    switchTo,
    backToSignIn,
  };
}

export function SignInForm(props: SignInFormProps): React.ReactElement {
  const { t } = useI18n();
  const {
    mode,
    deploymentMode,
    setMode,
    email,
    setEmail,
    name,
    setName,
    password,
    setPassword,
    setupSecret,
    setSetupSecret,
    setWorkspaceName,
    workspaceNameValue,
    code,
    setCode,
    backup,
    setBackup,
    error,
    setError,
    notice,
    busy,
    setAttempt,
    heading,
    submit,
    resend,
    resendCoolingDown,
    switchTo,
    backToSignIn,
  } = useOwnerEntry(props);
  const isCloud = deploymentMode === "cloud";
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (mode !== "loading") headingRef.current?.focus({ preventScroll: true });
  }, [mode]);

  const backToSignInButton = (
    <Button type="button" variant="ghost" className="w-full" disabled={busy} onClick={backToSignIn}>
      {t("Back to sign in")}
    </Button>
  );

  return (
    <section className="grid w-full max-w-3xl overflow-hidden rounded-window border border-line bg-surface shadow-card lg:grid-cols-[0.8fr_1fr]">
      <aside className="flex flex-col justify-between gap-6 border-b border-line bg-canvas p-6 lg:gap-12 lg:border-r lg:border-b-0 lg:p-8">
        <div className="flex items-center gap-3 text-lg font-semibold tracking-tight text-ink">
          <BrandMark className="size-8" />
          Meltiply
        </div>
        <div className="hidden max-w-sm space-y-5 lg:block">
          <p className="text-(length:--text-title) font-semibold leading-8 tracking-page-title text-ink">
            {t("One place to shape what’s next.")}
          </p>
          <p className="text-sm leading-relaxed text-ink-2">
            {t("Compose your posts, connect your channels, and publish on your terms.")}
          </p>
        </div>
        <div className="hidden items-start gap-3 border-t border-line pt-6 text-xs leading-relaxed text-ink-2 lg:flex">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p>
            {isCloud
              ? t("Your own workspace, ready after you verify your email.")
              : t(
                  "Self-hosted. Single owner. Your account is the only way into this installation.",
                )}
          </p>
        </div>
      </aside>
      <div className="flex flex-col justify-center p-6 sm:p-8">
        <div className="mb-6 space-y-2">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="text-(length:--text-title) leading-8 font-semibold tracking-page-title text-ink"
          >
            {heading}
          </h1>
          <p className="text-sm leading-relaxed text-ink-2">
            {mode === "setup"
              ? t(
                  "Create the only account for this installation. You’ll need the setup secret from your deployment configuration.",
                )
              : mode === "signup"
                ? t(
                    "Create your personal workspace. We’ll send a verification link to your email address.",
                  )
                : mode === "verify"
                  ? t(
                      "We sent a verification link to {email}. Open it to activate your account, then sign in.",
                      { email: email.trim() },
                    )
                  : mode === "factor"
                    ? t("Enter a code from your authenticator, or use a saved backup code.")
                    : mode === "recovery"
                      ? isCloud
                        ? t("We’ll send a reset link to your email address.")
                        : t("We’ll send a reset link to the owner’s email address.")
                      : mode === "reset"
                        ? t(
                            "Use a unique password or a long passphrase. All previous sessions will be signed out.",
                          )
                        : isCloud
                          ? t("Sign in to continue to your workspace.")
                          : t("Sign in with the owner account to continue to your workspace.")}
          </p>
        </div>
        {error && (
          <Alert id="auth-error" variant="destructive" className="mb-5">
            {t(error)}
          </Alert>
        )}
        {notice && (
          <p role="status" className="mb-5 text-sm leading-relaxed text-ink-2">
            {notice}
          </p>
        )}
        {mode === "loading" ? (
          <MeasuredSkeleton label={t("Checking installation…")} sample={<SignInSample />} />
        ) : mode === "unavailable" ? (
          <Button
            onClick={() => {
              setMode("loading");
              setAttempt((value) => value + 1);
            }}
          >
            {t("Try again")}
          </Button>
        ) : mode === "verify" ? (
          <div className="space-y-5">
            <Button
              type="button"
              size="lg"
              className="w-full"
              disabled={busy || resendCoolingDown}
              onClick={() => void resend()}
            >
              {busy ? t("Please wait…") : t("Resend verification")}
              <ArrowRight className="size-4" aria-hidden="true" />
            </Button>
            {backToSignInButton}
          </div>
        ) : (
          <form
            onSubmit={(event) => void submit(event)}
            className="space-y-5"
            aria-busy={busy}
            aria-describedby={error ? "auth-error" : undefined}
          >
            {(mode === "setup" || mode === "signup") && (
              <div className="space-y-2">
                <label htmlFor="auth-name" className="text-sm font-medium text-ink">
                  {t("Your name")}
                </label>
                <Input
                  id="auth-name"
                  autoComplete="name"
                  required
                  maxLength={100}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  disabled={busy}
                />
              </div>
            )}
            {(mode === "setup" ||
              mode === "signup" ||
              mode === "signin" ||
              mode === "recovery") && (
              <div className="space-y-2">
                <label htmlFor="auth-email" className="text-sm font-medium text-ink">
                  {t("Email address")}
                </label>
                <Input
                  id="auth-email"
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  disabled={busy}
                />
              </div>
            )}
            {(mode === "setup" || mode === "signup" || mode === "signin" || mode === "reset") && (
              <div className="space-y-2">
                <label htmlFor="auth-password" className="text-sm font-medium text-ink">
                  {t("Password")}
                </label>
                <Input
                  id="auth-password"
                  type="password"
                  autoComplete={mode === "signin" ? "current-password" : "new-password"}
                  minLength={mode === "signin" ? undefined : 8}
                  maxLength={128}
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={busy}
                />
                {mode !== "signin" && (
                  <p className="text-xs text-ink-3">
                    {t("8–128 characters. Passphrases and password managers welcome.")}
                  </p>
                )}
              </div>
            )}
            {mode === "setup" && (
              <div className="space-y-2">
                <label htmlFor="auth-workspace" className="text-sm font-medium text-ink">
                  {t("Workspace name")}
                </label>
                <Input
                  id="auth-workspace"
                  autoComplete="organization"
                  required
                  maxLength={200}
                  value={workspaceNameValue}
                  onChange={(event) => setWorkspaceName(event.target.value)}
                  disabled={busy}
                  aria-describedby="workspace-help"
                />
                <p id="workspace-help" className="text-xs leading-relaxed text-ink-3">
                  {t(
                    "Every member shares this Workspace, and you can rename it later in Settings.",
                  )}
                </p>
              </div>
            )}
            {mode === "setup" && (
              <div className="space-y-2">
                <label htmlFor="auth-setup" className="text-sm font-medium text-ink">
                  {t("Setup secret")}
                </label>
                <Input
                  id="auth-setup"
                  type="password"
                  autoComplete="off"
                  required
                  minLength={32}
                  value={setupSecret}
                  onChange={(event) => setSetupSecret(event.target.value)}
                  disabled={busy}
                  aria-describedby="setup-help"
                />
                <p id="setup-help" className="text-xs leading-relaxed text-ink-3">
                  {t(
                    "Use AUTH_SETUP_SECRET from your private deployment environment. It is not your account password.",
                  )}
                </p>
              </div>
            )}
            {mode === "factor" && (
              <div className="space-y-2">
                <label htmlFor="auth-code" className="text-sm font-medium text-ink">
                  {backup ? t("Backup code") : t("Authenticator code")}
                </label>
                <Input
                  id="auth-code"
                  autoComplete="one-time-code"
                  inputMode={backup ? "text" : "numeric"}
                  required
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  disabled={busy}
                />
              </div>
            )}
            <Button type="submit" size="lg" className="w-full" disabled={busy}>
              {busy
                ? t("Please wait…")
                : mode === "setup"
                  ? t("Create owner account")
                  : mode === "signup"
                    ? t("Create account")
                    : mode === "recovery"
                      ? t("Send reset link")
                      : mode === "reset"
                        ? t("Update password")
                        : mode === "factor"
                          ? t("Verify and sign in")
                          : t("Sign in")}
              <ArrowRight className="size-4" aria-hidden="true" />
            </Button>
            {mode === "signin" && (
              <div className="flex flex-wrap justify-between gap-2">
                <Button
                  type="button"
                  variant="link"
                  className="h-auto p-0 text-xs"
                  disabled={busy}
                  onClick={() => switchTo("recovery")}
                >
                  {t("Forgot password?")}
                </Button>
                <Button
                  type="button"
                  variant="link"
                  className="h-auto p-0 text-xs"
                  disabled={busy || resendCoolingDown}
                  onClick={() => void resend()}
                >
                  {t("Resend verification")}
                </Button>
                {isCloud && (
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto p-0 text-xs"
                    disabled={busy}
                    onClick={() => switchTo("signup")}
                  >
                    {t("Create account")}
                  </Button>
                )}
              </div>
            )}
            {mode === "signup" && (
              <Button
                type="button"
                variant="link"
                className="h-auto p-0 text-xs"
                disabled={busy}
                onClick={backToSignIn}
              >
                {t("I already have an account")}
              </Button>
            )}
            {mode === "factor" && (
              <Button
                type="button"
                variant="link"
                className="h-auto p-0 text-xs"
                disabled={busy}
                onClick={() => {
                  setBackup(!backup);
                  setCode("");
                  setError(null);
                }}
              >
                {backup ? t("Use authenticator instead") : t("Use a backup code")}
              </Button>
            )}
            {(mode === "recovery" || mode === "factor" || mode === "reset") && backToSignInButton}
          </form>
        )}
      </div>
    </section>
  );
}
