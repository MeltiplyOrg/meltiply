import { lazy, StrictMode, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { createRouter, RouterProvider } from "@tanstack/react-router";

import {
  FrontendErrorBoundary,
  FrontendErrorFallback,
} from "@/components/layout/frontend-error-boundary";
import { SmoothScroll } from "@/components/layout/smooth-scroll";
import { WorkspaceBootSkeleton } from "@/components/layout/workspace-boot-skeleton";
import { I18nProvider, preloadStoredLanguage } from "@/lib/i18n";
import { ThemeProvider } from "@/lib/theme";
import { isDevMode, isUiPreview } from "@/lib/env";
import { installFrontendErrorLogging } from "@/lib/frontend-telemetry";
import { createAppQueryClient } from "@/app/query-client";
import { AppQueryProvider } from "@/app/query-provider";
import { routeTree } from "@/routeTree.gen";
import favicon from "@meltiply/ui/favicon.svg?url";

const WorkspaceLoadingSkeleton = lazy(async () => {
  const { WorkspaceLoadingSkeleton } =
    await import("@/components/layout/workspace-loading-skeleton");
  return { default: WorkspaceLoadingSkeleton };
});

const CookieNotice = lazy(async () => {
  const { CookieNotice } = await import("@meltiply/ui/cookie-notice");
  return { default: CookieNotice };
});

const DevBox = isDevMode()
  ? lazy(async () => {
      const { DevBox } = await import("@/components/devbox/dev-box");
      return { default: DevBox };
    })
  : null;

const queryClient = createAppQueryClient();

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultErrorComponent: FrontendErrorFallback,
  defaultPendingComponent: WorkspaceLoadingSkeleton,
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

async function bootstrap(): Promise<void> {
  let previewControls: ReactNode = null;
  if (isUiPreview()) {
    const [{ startPreview }, { PreviewControls }] = await Promise.all([
      import("./preview/browser"),
      import("./preview/controls"),
    ]);
    await startPreview();
    previewControls = <PreviewControls />;
  }
  const root = document.getElementById("root");
  if (!root) throw new Error("Meltiply root element is missing.");

  installFrontendErrorLogging();

  await preloadStoredLanguage().catch(() => undefined);

  createRoot(root).render(
    <StrictMode>
      <link rel="icon" type="image/svg+xml" href={favicon} />
      <ThemeProvider>
        <I18nProvider loadingFallback={<WorkspaceBootSkeleton />}>
          <FrontendErrorBoundary>
            <SmoothScroll />
            <Suspense fallback={null}>
              <CookieNotice policyUrl="https://meltiply.com/docs/cookies" />
            </Suspense>
            <AppQueryProvider client={queryClient}>
              <Suspense fallback={<WorkspaceBootSkeleton />}>
                <RouterProvider router={router} context={{ queryClient }} />
              </Suspense>
            </AppQueryProvider>
            {DevBox && (
              <Suspense fallback={null}>
                <DevBox previewControls={previewControls} />
              </Suspense>
            )}
          </FrontendErrorBoundary>
        </I18nProvider>
      </ThemeProvider>
    </StrictMode>,
  );
}

void bootstrap().catch((error: unknown) => {
  console.error("Frontend bootstrap failed", error);
  const root = document.getElementById("root");
  if (root) root.textContent = "The application could not start. Reload to try again.";
});
