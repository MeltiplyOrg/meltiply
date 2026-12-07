import { ArrowRight, MailCheck, ShieldCheck } from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { workspaceRoleLabel } from "@/lib/format";
import { useI18n } from "@/lib/i18n";

export function InvitationSample({ signedIn }: { signedIn: boolean }) {
  const { t } = useI18n();
  const fields = [
    { label: t("Your name"), help: null },
    { label: t("Email address"), help: t("The invitation is locked to this email address.") },
    {
      label: t("Password"),
      help: t("8–128 characters. Passphrases and password managers welcome."),
    },
  ];
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <span className="inline-flex items-center gap-2 text-xs font-medium uppercase tracking-widest">
          <ShieldCheck className="size-3.5" />
          {t("Workspace invitation")}
        </span>
        <h1 className="text-(length:--text-title) font-semibold leading-8 tracking-page-title">
          {t("Join {workspace}", { workspace: t("Meltiply Workspace") })}
        </h1>
        <p className="text-sm leading-relaxed">
          {t("You were invited as {role} for {email}.", {
            email: "creator@example.com",
            role: workspaceRoleLabel(t, "editor"),
          })}
        </p>
      </div>
      {signedIn ? (
        <p className="text-sm">{t("Accepting your invitation…")}</p>
      ) : (
        <div className="space-y-4">
          {fields.map(({ label, help }) => (
            <div key={label} className="space-y-2">
              <span className="text-sm font-medium">{label}</span>
              <Input readOnly />
              {help && <p className="text-xs">{help}</p>}
            </div>
          ))}
          <Button className="w-full">
            {t("Create account")}
            <ArrowRight className="size-4" />
          </Button>
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5">
              <MailCheck className="size-3.5" />
              {t("Email verification is required before joining.")}
            </span>
            <span className="font-medium">{t("I already have an account")}</span>
          </div>
        </div>
      )}
    </div>
  );
}
