import { createFileRoute } from "@tanstack/react-router";

import { OperatorSearchPage } from "@/components/operator/operator-console";

export const Route = createFileRoute("/operator/")({
  component: OperatorSearchPage,
});
