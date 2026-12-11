import { createFileRoute, Link, Outlet } from "@tanstack/react-router";

import { OperatorHostGate } from "@/components/operator/operator-console";
import { useI18n } from "@/lib/i18n";

function OperatorLayout() {
  const { t } = useI18n();
  return (
    <OperatorHostGate>
      <div className="min-h-screen bg-canvas text-foreground">
        <header className="border-b border-line px-4 py-3">
          <Link className="text-sm font-semibold" to="/operator">
            {t("Operator Console")}
          </Link>
        </header>
        <Outlet />
      </div>
    </OperatorHostGate>
  );
}

export const Route = createFileRoute("/operator")({
  component: OperatorLayout,
});
