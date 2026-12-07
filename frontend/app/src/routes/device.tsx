import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";

import DeviceConsentRoute from "@/app/device-consent-route";

export const Route = createFileRoute("/device")({
  errorComponent,
  component: DeviceConsentRoute,
});
