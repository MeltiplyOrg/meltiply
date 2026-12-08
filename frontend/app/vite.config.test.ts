import type { Plugin, PluginOption } from "vite";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import viteConfig from "./vite.config";

type Middleware = (
  request: { headers: Record<string, string | undefined>; url?: string },
  response: {
    end: () => void;
    writeHead: (status: number, headers: Record<string, string>) => void;
  },
  next: () => void,
) => void;

async function canonicalMiddleware(frontendUrl: string): Promise<Middleware> {
  vi.stubEnv("APP_URL", frontendUrl);
  const config = viteConfig({ command: "serve", mode: "test" });
  const plugin = config.plugins?.find(
    (candidate) =>
      typeof candidate === "object" &&
      candidate !== null &&
      "name" in candidate &&
      candidate.name === "meltiply-canonical-frontend-origin",
  ) as Plugin | undefined;
  if (!plugin) throw new Error("canonical frontend origin plugin is unavailable");
  let middleware: Middleware | undefined;

  const configureServer =
    typeof plugin.configureServer === "function"
      ? plugin.configureServer
      : plugin.configureServer?.handler;
  if (!configureServer) {
    throw new Error("canonical frontend origin plugin is unavailable");
  }
  await configureServer.call(
    {} as never,
    {
      middlewares: { use: (handler: Middleware) => (middleware = handler) },
    } as never,
  );
  if (!middleware) throw new Error("canonical frontend origin middleware is unavailable");
  return middleware;
}

function invoke(
  middleware: Middleware,
  request: { headers: Record<string, string | undefined>; url?: string },
) {
  let ended = false;
  let nextCalled = false;
  let head: { headers: Record<string, string>; status: number } | undefined;
  middleware(
    request,
    {
      end: () => {
        ended = true;
      },
      writeHead: (status, headers) => {
        head = { headers, status };
      },
    },
    () => {
      nextCalled = true;
    },
  );
  return { ended, head, nextCalled };
}

afterEach(() => vi.unstubAllEnvs());

function flattenPlugins(option: PluginOption): Plugin[] {
  if (Array.isArray(option)) return option.flatMap(flattenPlugins);
  return option && "name" in option ? [option] : [];
}

async function alchemyDefine(plugins: Plugin[], appUrl: string) {
  const plugin = plugins.find((candidate) => candidate.name === "meltiply-alchemy-app-url");
  const hook = plugin?.config;
  const handler = hook && "handler" in hook ? hook.handler : hook;
  const result = await handler?.call(
    {} as never,
    { define: { "import.meta.env.VITE_APP_URL": JSON.stringify(appUrl) } },
    { command: "build", mode: "test" },
  );
  return result?.define;
}

async function resolveBuild(appUrl: string, alchemyInjected: boolean) {
  vi.stubEnv("APP_URL", alchemyInjected ? "https://ambient.example.test" : appUrl);
  vi.stubEnv("ALCHEMY_CLOUDFLARE_VITE_INJECTED", alchemyInjected ? "1" : undefined);
  const config = viteConfig({ command: "build", mode: "test" });
  const plugins = flattenPlugins(config.plugins);
  return {
    define: { ...config.define, ...(await alchemyDefine(plugins, appUrl)) },
    hasCloudflarePlugin: plugins.some(({ name }) => name.startsWith("vite-plugin-cloudflare")),
  };
}

describe("Alchemy-managed builds", () => {
  it("keeps the Cloudflare plugin for Vite+ commands", async () => {
    expect((await resolveBuild("https://app.example.test", false)).hasCloudflarePlugin).toBe(true);
  });

  it("leaves the Cloudflare plugin to Alchemy when Alchemy injects its own", async () => {
    expect((await resolveBuild("https://app.example.test", true)).hasCloudflarePlugin).toBe(false);
  });

  it.each([
    "https://app.meltiply.com",
    "http://128.0.0.1:3000",
    "http://localhost.example.com",
    "http://[::ffff:128.0.0.1]:3000",
    "http://[::2]:3000",
  ])("bakes the declared APP_URL %s instead of the ambient one", async (appUrl) => {
    expect((await resolveBuild(appUrl, true)).define).toEqual({
      "import.meta.env.APP_URL": JSON.stringify(appUrl),
    });
  });

  it("bakes no APP_URL when Alchemy declares none", async () => {
    expect((await resolveBuild("", true)).define).toEqual({});
  });

  it.each([
    "http://localhost:3000",
    "http://LOCALHOST:3000",
    "http://localhost.:3000",
    "http://sub.localhost:3000",
    "http://127.0.0.1:3000",
    "http://127.2:3000",
    "http://127.255.255.254:3000",
    "http://[::1]:3000",
    "http://[0:0:0:0:0:0:0:1]:3000",
    "http://[::ffff:127.0.0.1]:3000",
    "http://[::ffff:127.255.255.255]:3000",
    "http://[::ffff:7f00:0]:3000",
  ])("never bakes the loopback APP_URL %s into an Alchemy bundle", async (appUrl) => {
    expect((await resolveBuild(appUrl, true)).define).toEqual({});
  });

  it("keeps a loopback APP_URL for local Vite+ builds", async () => {
    expect((await resolveBuild("http://127.0.0.1:3000", false)).define).toEqual({
      "import.meta.env.APP_URL": '"http://127.0.0.1:3000"',
    });
  });
});

describe("canonical frontend origin middleware", () => {
  it("308: redirects alternate-host HTML navigation to the canonical origin", async () => {
    const middleware = await canonicalMiddleware("http://dashboard.example.test:3000");

    expect(
      invoke(middleware, {
        headers: { accept: "text/html", host: "100.64.0.1:3000" },
        url: "/dashboard?tab=activity",
      }),
    ).toEqual({
      ended: true,
      head: {
        headers: { Location: "http://dashboard.example.test:3000/dashboard?tab=activity" },
        status: 308,
      },
      nextCalled: false,
    });
  });

  it("308: neutralizes a protocol-relative path to root", async () => {
    const middleware = await canonicalMiddleware("http://dashboard.example.test:3000");

    expect(
      invoke(middleware, {
        headers: { accept: "text/html", host: "100.64.0.1:3000" },
        url: "//evil.test/phish",
      }),
    ).toEqual({
      ended: true,
      head: {
        headers: { Location: "http://dashboard.example.test:3000/" },
        status: 308,
      },
      nextCalled: false,
    });
  });

  it("passes through requests already on the canonical host", async () => {
    const middleware = await canonicalMiddleware("http://dashboard.example.test:3000");

    expect(
      invoke(middleware, {
        headers: { accept: "text/html", host: "dashboard.example.test:3000" },
        url: "/dashboard",
      }),
    ).toEqual({ ended: false, head: undefined, nextCalled: true });
  });

  it("passes through non-HTML asset requests on an alternate host", async () => {
    const middleware = await canonicalMiddleware("http://dashboard.example.test:3000");

    expect(
      invoke(middleware, {
        headers: { accept: "application/javascript", host: "100.64.0.1:3000" },
        url: "/src/main.tsx",
      }),
    ).toEqual({ ended: false, head: undefined, nextCalled: true });
  });
});
