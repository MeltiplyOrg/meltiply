import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render } from "@testing-library/react";
import { useState, type ReactNode } from "react";

type TestRouter = ReturnType<typeof createRouter>;

export type TestRouteDefinition = {
  component: () => React.ReactElement;
  path: string;
};

function createRouteTestRouter(
  routes: readonly TestRouteDefinition[],
  initialEntries: string[],
): TestRouter {
  const rootRoute = createRootRoute();
  const children = routes.map((route) =>
    createRoute({
      component: route.component,
      getParentRoute: () => rootRoute,
      path: route.path,
    }),
  );
  return createRouter({
    history: createMemoryHistory({ initialEntries }),
    routeTree: rootRoute.addChildren(children),
  });
}

export async function renderTestRoutes(
  routes: readonly TestRouteDefinition[],
  initialEntries: string[],
): Promise<ReturnType<typeof render> & { router: TestRouter }> {
  const router = createRouteTestRouter(routes, initialEntries);
  await act(() => router.load());
  return { ...render(<RouterProvider router={router} />), router };
}

export function TestMemoryRouter({
  children,
  initialEntries = ["/"],
}: {
  children: ReactNode;
  initialEntries?: string[];
}): React.ReactElement {
  const [router] = useState(() =>
    createRouter({
      history: createMemoryHistory({ initialEntries }),
      routeTree: createRootRoute(),
    }),
  );
  return <RouterContextProvider router={router}>{children}</RouterContextProvider>;
}
