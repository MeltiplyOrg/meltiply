import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import mdx from "@astrojs/mdx";
import { unified } from "@astrojs/markdown-remark";
import {
  rehypeCode,
  remarkCodeTab,
  remarkHeading,
  remarkNpm,
  remarkStructure,
} from "fumadocs-core/mdx-plugins";

const publicUrl = process.env.PUBLIC_SITE_URL?.trim() || "https://meltiply.com";

const remarkPlugins = [
  remarkHeading,
  remarkCodeTab,
  remarkNpm,
  [remarkStructure, { exportAs: "structuredData" }],
];
const rehypePlugins = [rehypeCode];

// @alchemy.run/frontend-frameworks@2.0.0-beta.88 pre-bundles `prerender` even in Node mode.
// Its cache hash changes during startup, loading Astro's environment registry twice and
// leaving every `alchemy dev` page blank.
const unbundledNodePrerender = {
  name: "meltiply:unbundled-node-prerender",
  enforce: "pre",
  apply: "serve",
  configEnvironment: (name) =>
    name === "prerender" ? { optimizeDeps: { noDiscovery: true, include: [] } } : undefined,
};

export default defineConfig({
  output: "static",
  site: publicUrl,
  server: { allowedHosts: [new URL(publicUrl).hostname] },
  prefetch: { prefetchAll: true, defaultStrategy: "viewport" },
  markdown: {
    syntaxHighlight: false,
    processor: unified({ remarkPlugins, rehypePlugins }),
  },
  integrations: [
    react(),
    mdx({ extendMarkdownConfig: true, syntaxHighlight: false }),
    sitemap({ filter: (page) => !page.includes("/404") }),
  ],
  vite: { plugins: [tailwindcss(), unbundledNodePrerender] },
});
