import { describe, expect, it } from "vite-plus/test";

import type { ApiRuntimeEnv } from "../src/bindings";
import { flowExplorerEnabled, flowGraph } from "../src/flow-observability";

const testEnv = {
  ALLOWED_ORIGINS: "http://localhost:3000",
  APP_URL: "http://localhost:3000",
  DB_AUTHENTICATED: {} as Hyperdrive,
  DB_SYSTEM: {} as Hyperdrive,
  ENVIRONMENT: "test",
  VERSION: "1.0.0-target.0",
} satisfies ApiRuntimeEnv;

describe("flowExplorerEnabled", () => {
  it.each([
    ["local", true],
    ["test", true],
    ["selfhost", false],
    ["staging", false],
    ["preview", false],
    ["production", false],
  ] as const)("%s environment", (environment, enabled) => {
    expect(flowExplorerEnabled({ ...testEnv, ENVIRONMENT: environment })).toEqual(enabled);
  });
});

describe("flowGraph", () => {
  it("connects every edge between declared nodes", () => {
    const graph = flowGraph();
    const nodeKeys = new Set(graph.nodes.map((node) => node.key));

    expect(graph.nodes.length).toBeGreaterThan(0);
    expect(graph.edges.length).toBeGreaterThan(0);
    expect(graph.edges.every((edge) => nodeKeys.has(edge.from) && nodeKeys.has(edge.to))).toEqual(
      true,
    );
  });
});
