import { createFileRoute } from "@tanstack/react-router";

import DeviceConsentRoute from "@/app/device-consent-route";

export const Route = createFileRoute("/device")({
  component: DeviceConsentRoute,
});
