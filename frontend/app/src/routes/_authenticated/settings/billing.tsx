import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";
import { BillingSettingsSection } from "@/components/settings/billing-settings-section";

export const Route = createFileRoute("/_authenticated/settings/billing")({
  errorComponent,
  component: () => (
    <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6">
      <BillingSettingsSection />
    </div>
  ),
});
