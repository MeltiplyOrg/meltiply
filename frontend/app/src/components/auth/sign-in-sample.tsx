import { ArrowRight } from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { useI18n } from "@/lib/i18n";

export function SignInSample() {
  const { t } = useI18n();
  return (
    <div className="space-y-5">
      {[t("Email address"), t("Password")].map((label) => (
        <div key={label} className="space-y-2">
          <span className="text-sm font-medium">{label}</span>
          <Input readOnly />
        </div>
      ))}
      <Button size="lg" className="w-full">
        {t("Sign in")}
        <ArrowRight className="size-4" />
      </Button>
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="link" className="h-auto p-0 text-xs">
          {t("Forgot password?")}
        </Button>
        <Button variant="link" className="h-auto p-0 text-xs">
          {t("Resend verification")}
        </Button>
      </div>
    </div>
  );
}
